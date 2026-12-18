import { execFile } from 'node:child_process'
import { createHash } from 'node:crypto'
import { cp, lstat, mkdtemp, open, readFile, realpath, rm } from 'node:fs/promises'
import { basename, isAbsolute, join, resolve } from 'node:path'
import { withInputFile } from './operations.js'
import { characterModel } from './model.js'
import { normalizeQuestRewards, filterQuestWarnings, QUEST_REWARD_KEYS } from './quest-rewards.js'

const allowedBuildHosts = new Set(['www.wegame.com.cn', 'wegame.com.cn', 'pobb.in', 'poe.ninja', 'poe2db.tw', 'd2core.com', 'www.d2core.com', 'solvedexile.com'])
const wegameHosts = new Set(['www.wegame.com.cn', 'wegame.com.cn'])
const wegameRoleEndpoint = 'https://www.wegame.com.cn/api/v1/wegame.pallas.poe2.Profile/GetRoleInfo'
const wegameSharePattern = /^#\/share\/([A-Za-z0-9_=-]{8,512})(?:[/?].*)?$/
const CHARACTER_NAME_LIMIT = 24
const slotArgs = (slot) => ['--target', slot]

export function buildSource(value) {
  if (typeof value !== 'string' || !value.trim() || value.length > 2 * 1024 * 1024) throw new Error('BUILD_SOURCE_REQUIRED')
  const raw = value.trim()
  if (/^https:\/\//i.test(raw)) {
    const url = new URL(raw)
    if (!allowedBuildHosts.has(url.hostname) || url.username || url.password || url.port || url.href.length > 2048) throw new Error('不支持的构筑来源')
    return { url: url.href }
  }
  if (/^e[AJN][A-Za-z0-9_+/-]+={0,2}$/.test(raw) || /^\s*(?:<\?xml[^>]*\?>\s*)?<PathOfBuilding(?:2)?[\s>]/i.test(raw)) return { text: raw }
  throw new Error('只接受构筑分享码、PoB2 XML 或支持的 HTTPS 链接，不接受本机路径')
}

export function wegameShareCode(source) {
  let input
  try { input = buildSource(source) } catch { return null }
  if (!input.url) return null
  const url = new URL(input.url)
  if (!wegameHosts.has(url.hostname)) return null
  const match = wegameSharePattern.exec(url.hash)
  return match ? match[1] : null
}

function cleanGameName(value) {
  if (typeof value !== 'string') return null
  const name = value.trim().replace(/\s+/g, ' ')
  if (!name || name.length > CHARACTER_NAME_LIMIT || /[\u0000-\u001f\u007f]/.test(name)) return null
  return name
}

const pause = (ms, signal) => new Promise((resolve) => {
  if (!ms) { resolve(); return }
  const timer = setTimeout(done, ms)
  function done() { clearTimeout(timer); signal?.removeEventListener('abort', done); resolve() }
  signal?.addEventListener('abort', done, { once: true })
})

export async function fetchWegameCharacterName(source, { signal, fetchImpl = globalThis.fetch, timeoutMs = 4000, retryDelays = [0, 500, 1000] } = {}) {
  const code = wegameShareCode(source)
  if (!code || typeof fetchImpl !== 'function') return null
  const scope = new AbortController()
  const onAbort = () => scope.abort()
  if (signal) { if (signal.aborted) return null; signal.addEventListener('abort', onAbort, { once: true }) }
  const timer = setTimeout(onAbort, timeoutMs)
  try {
    for (const delay of retryDelays) {
      await pause(delay, scope.signal)
      if (scope.signal.aborted) return null
      let response
      try {
        response = await fetchImpl(wegameRoleEndpoint, {
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            Origin: 'https://www.wegame.com.cn',
            Referer: 'https://www.wegame.com.cn/helper/poe2/',
            'user-agent': 'Mozilla/5.0',
          },
          body: JSON.stringify({ share_code: code, area: 0, from_src: 'poe2_helper' }),
          signal: scope.signal,
        })
      } catch { continue }
      if (!response?.ok) continue
      let data
      try { data = await response.json() } catch { return null }
      const errorCode = data?.result?.error_code
      if (errorCode != null && Number(errorCode) !== 0 && Number(errorCode) !== 8000014) return null
      if (Number(errorCode) === 8000014) continue
      return cleanGameName(data?.role?.name)
    }
    return null
  } finally {
    clearTimeout(timer)
    signal?.removeEventListener('abort', onAbort)
  }
}

export function legacyCharacterSource(file) {
  if (typeof file !== 'string' || !isAbsolute(file)) return undefined
  const limit = 16 * 1024
  return async () => {
    try {
      const handle = await open(file, 'r')
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > limit) throw new Error('LEGACY_CHARACTER_INVALID')
        const bytes = Buffer.alloc(limit + 1)
        const { bytesRead } = await handle.read(bytes, 0, bytes.length, 0)
        if (bytesRead > limit) throw new Error('LEGACY_CHARACTER_INVALID')
        const value = JSON.parse(bytes.toString('utf8', 0, bytesRead).replace(/^\uFEFF/, ''))
        const { url } = buildSource(value?.shareUrl)
        if (!url || !wegameHosts.has(new URL(url).hostname)) throw new Error('LEGACY_CHARACTER_INVALID')
        return url
      } finally { await handle.close() }
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('LEGACY_CHARACTER_MISSING')
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw new Error('LEGACY_CHARACTER_UNREADABLE')
      throw new Error('LEGACY_CHARACTER_INVALID')
    }
  }
}

export function legacyWorkbenchSource(file) {
  if (typeof file !== 'string' || !isAbsolute(file) || basename(file).toLowerCase() !== 'wb.xml') return undefined
  const limit = 2 * 1024 * 1024
  const configPath = resolve(file)
  const id = createHash('sha256').update(process.platform === 'win32' ? configPath.toLowerCase() : configPath).digest('hex')
  return { id, async read() {
    try {
      const handle = await open(configPath,'r')
      try {
        const info = await handle.stat()
        if (!info.isFile() || info.size > limit) throw new Error('LEGACY_DRAFT_INVALID')
        const bytes = Buffer.alloc(limit + 1)
        const { bytesRead } = await handle.read(bytes,0,bytes.length,0)
        if (bytesRead > limit) throw new Error('LEGACY_DRAFT_INVALID')
        const xml = bytes.toString('utf8',0,bytesRead).replace(/^\uFEFF/,'')
        if (/[\0\uFFFD]|<!DOCTYPE|<!ENTITY/i.test(xml) || !/^\s*(?:<\?xml[^>]*\?>\s*)?<PathOfBuilding(?:2)?[\s>]/i.test(xml)) throw new Error('LEGACY_DRAFT_INVALID')
        return xml
      } finally { await handle.close() }
    } catch (error) {
      if (error?.code === 'ENOENT') throw new Error('LEGACY_DRAFT_MISSING')
      if (error?.code === 'EACCES' || error?.code === 'EPERM') throw new Error('LEGACY_DRAFT_UNREADABLE')
      throw new Error('LEGACY_DRAFT_INVALID')
    }
  } }
}

export function readCliJson(stdout) {
  try { return JSON.parse(stdout.trim().replace(/^\uFEFF/, '')) }
  catch { return null }
}

// Read only canonical PoB XML. The bridge supplies gem identity, never the containing build.
export function transplantSupportIdentity(original, edited, { group, index, priorSkillId }) {
  const invalid = () => { throw new Error('SUPPORT_XML_NOT_VERIFIED') }
  const locate = (xml) => {
    if (typeof xml !== 'string' || Buffer.byteLength(xml) > 2 * 1024 * 1024 || /[\0\uFFFD]/.test(xml)) invalid()
    const stack = [], gems = []
    let offset = 0, roots = 0, sections = 0, matches = 0
    const lex = /<!--[^]*?-->|<!\[CDATA\[[^]*?\]\]>|<\?xml\s[^<>]*?\?>|<\/?[A-Za-z_][\w.-]*(?:"[^"<]*"|'[^'<]*'|[^<>"'])*>/g
    for (const token of xml.matchAll(lex)) {
      const tag = token[0], gap = xml.slice(offset,token.index)
      if (gap.includes('<') || (!stack.length && gap.trim())) invalid()
      offset = token.index + tag.length
      if (/^<\?(?:xml\s)|^<!--|^<!\[CDATA\[/.test(tag)) continue
      const parts = /^<(\/?)([\w.-]+)([^]*?)(\/?)>$/.exec(tag)
      if (!parts) invalid()
      const [,close,name,body,self] = parts
      if (close) {
        if (body.trim() || self || stack.pop()?.name !== name) invalid()
        continue
      }
      const attrs = new Map()
      let prefix = 0
      for (const attr of body.matchAll(/\s+([A-Za-z_][\w.-]*)\s*=\s*("[^"<]*"|'[^'<]*')/g)) {
        if (attr.index !== prefix || attrs.has(attr[1])) invalid()
        prefix += attr[0].length
        attrs.set(attr[1],{ quoted:attr[2], start:attr.index, length:attr[0].length })
      }
      if (body.slice(prefix).trim()) invalid()
      const value = key=>attrs.get(key)?.quoted.slice(1,-1)
      const parent = stack.at(-1), node = { name }
      if (!parent && (++roots !== 1 || !/^PathOfBuilding2?$/.test(name))) invalid()
      if (stack.length===1 && name==='Skills') {
        if (++sections !== 1 || !/^\d+$/.test(value('activeSkillSet')||'')) invalid()
        node.active = value('activeSkillSet')
      }
      if (parent?.active && name==='SkillSet' && value('id')===parent.active) {
        if (++matches !== 1) invalid()
        node.group = 0
      }
      if (parent?.group !== undefined && name==='Skill') {
        if (++parent.group === group) node.gem = 0
      }
      if (parent?.gem !== undefined && name==='Gem' && ++parent.gem === index) {
        if (!self) invalid()
        gems.push({ attrs, value, body, bodyStart: token.index+name.length+1, bodyEnd:token.index+tag.length-2 })
      }
      if (!self) stack.push(node)
    }
    if (xml.slice(offset).trim() || stack.length || roots!==1 || sections!==1 || matches!==1 || gems.length!==1) invalid()
    return gems[0]
  }
  const before = locate(original), after = locate(edited)
  const next = after.value('skillId')
  if (before.value('skillId')!==priorSkillId || !next || next===priorSkillId || !after.value('gemId') || !after.value('nameSpec')) invalid()
  const keys = ['gemId','skillId','nameSpec','variantId']
  let body = before.body
  for (const attr of keys.map(key=>before.attrs.get(key)).filter(Boolean).sort((a,b)=>b.start-a.start)) {
    body = body.slice(0,attr.start)+body.slice(attr.start+attr.length)
  }
  const replacements = keys.flatMap(key=>after.attrs.has(key) ? [` ${key}=${after.attrs.get(key).quoted}`] : [])
  return original.slice(0,before.bodyStart)+body+replacements.join('')+original.slice(before.bodyEnd)
}

export function createBrainSupportEditor({ binary, engineSeed, runtimeDir }) {
  if (![binary, engineSeed, runtimeDir].every(value=>typeof value === 'string' && isAbsolute(value))) return undefined
  const required = process.platform === 'win32' ? ['bin/lua51.dll','bin/lua-utf8.dll','bin/zlib1.dll','PathOfBuilding-PoE2/src/HeadlessWrapper.lua'] : []
  if (!required.length) return undefined
  let prepared
  const getEngine = () => prepared ||= (async () => {
    const root = await mkdtemp(join(runtimeDir,'brain-engine-'))
    const dir = join(root,'pob2')
    try {
      for (const file of required) if (!(await lstat(join(engineSeed,file))).isFile()) throw new Error('BRAIN_ENGINE_NOT_READY')
      await cp(await realpath(engineSeed), dir, { recursive:true, force:false, errorOnExist:true, filter:async path=>!(await lstat(path)).isSymbolicLink() })
      for (const file of required) if (!(await lstat(join(dir,file))).isFile()) throw new Error('BRAIN_ENGINE_NOT_READY')
      return dir
    } catch {
      await rm(root,{recursive:true,force:true})
      throw new Error('BRAIN_ENGINE_NOT_READY')
    }
  })().catch(error=>{prepared=undefined;throw error})
  return async ({ xml, group, oldName, support }, { signal } = {}) => {
    signal?.throwIfAborted()
    const dir = await getEngine()
    const cache = await mkdtemp(join(runtimeDir,'brain-edit-'))
    try {
      const env = Object.fromEntries(Object.entries(process.env).filter(([key])=>!/^(?:POE2BRAIN_|POB2_|LUA_|POE2_.*(?:COOKIE|SESSID)|POESESSID$)/i.test(key)))
      Object.assign(env,{ POE2BRAIN_CACHE_DIR:cache, POE2BRAIN_POB2_DIR:dir, POE2BRAIN_POB_AUTO_DAEMON:'0', POE2BRAIN_NO_UPDATE_CHECK:'1', POE2BRAIN_NO_AUTO_UPDATE:'1', POE2BRAIN_LOG:'0' })
      const run = async (argv) => {
        signal?.throwIfAborted()
        const response = await execute(binary,['pob',...argv,'--slot','support-edit','--json'],{env,cwd:cache,timeoutMs:40000})
        signal?.throwIfAborted()
        const out = readCliJson(response.stdout)
        if (!response.ok || !out || out.ok === false) throw new Error('SUPPORT_EDITOR_FAILED')
        return out
      }
      await withInputFile(xml,file=>run(['load',file]))
      const result = await run(['what-if','--gem-edit',JSON.stringify({ skill_group:group, gem:oldName, op:'replace_support', support }), '--apply'])
      if (result.applied !== true || result.no_op === true) throw new Error('SUPPORT_EDITOR_NOT_APPLIED')
      const output = join(cache,'edited.txt')
      await run(['export','--format','code','--out',output])
      if ((await lstat(output)).size > 2 * 1024 * 1024) throw new Error('SUPPORT_EDITOR_EXPORT_INVALID')
      return buildSource(await readFile(output,'utf8')).text
    } finally { await rm(cache,{recursive:true,force:true}) }
  }
}

export class CliFailure extends Error {
  constructor(command, code) {
    super(`${command}: ${code || 'POE2_INVALID_RESPONSE'}`)
    this.code = code
  }
}

export function execute(binary, args, { env, cwd, timeoutMs = 120000 } = {}) {
  return new Promise((done) => {
    execFile(binary, args, { env, cwd, timeout: timeoutMs, windowsHide: true, encoding: 'utf8', maxBuffer: 24 * 1024 * 1024 }, (error, stdout, stderr) => {
      done({ ok: !error, exitCode: error?.code ?? 0, stdout, stderr, killed: Boolean(error?.killed) })
    })
  })
}

export function createPobRunner({ binary, runtimeDir, engineDir, port, requireTradeCookie = false, getTradeCookie = () => undefined }) {
  if (![binary, runtimeDir, engineDir].every((value) => typeof value === 'string' && isAbsolute(value)) || !Number.isInteger(port) || port < 1024 || port > 65535) {
    throw new Error('Candidate PoB2 requires an explicit binary, engine, private runtime and port')
  }
  const runtime = resolve(runtimeDir)
  const baseEnv = { ...process.env }
  for (const key of Object.keys(baseEnv)) {
    if (/^(?:POB2_|POE2_.*(?:COOKIE|SESSID)|POESESSID$)/i.test(key)) delete baseEnv[key]
  }
  const env = {
    ...baseEnv, POB2_RUNTIME_DIR: runtime, POB2_ENGINE_DIR: resolve(engineDir),
    POB2_DAEMON_HOST: '127.0.0.1', POB2_DAEMON_PORT: String(port), POB2_DAEMON_IDLE_SEC: '300',
  }
  async function run(args, { signal, timeoutMs, trade = false } = {}) {
    signal?.throwIfAborted()
    // A running daemon call is allowed to settle; the job remains “cancelling” until then.
    // Abandoned pipelines cannot proceed to subsequent work or commit their state.
    const cookie = trade ? await getTradeCookie() : undefined
    signal?.throwIfAborted()
    if (trade && requireTradeCookie && !cookie) throw new Error('CN_TRADE_NOT_AUTHORIZED')
    const response = await execute(binary, [...args, '--quiet', '--json'], { env: cookie ? { ...env, POB2_CN_POESESSID: cookie } : env, timeoutMs })
    signal?.throwIfAborted()
    const data = readCliJson(response.stdout)
    if (!response.ok || !data || data.ok === false) {
      const code = typeof data?.code === 'string' && /^POE2-[A-Z0-9-]{1,70}$/.test(data.code) ? data.code : response.killed ? 'POE2-TIMEOUT' : 'POE2-INVALID-RESPONSE'
      throw new CliFailure(args.slice(0, args[0] === 'what-if' || args[0] === 'trade' || args[0] === 'craft' ? 2 : 1).join(' '), code)
    }
    return data
  }
  async function validateIsolation(liveRuntime) {
    if (!isAbsolute(liveRuntime)) throw new Error('Live runtime path is required for the isolation check')
    const normalize = (value) => process.platform === 'win32' ? value.toLowerCase() : value
    const [privatePath, livePath] = await Promise.all([realpath(runtime).catch(() => runtime), realpath(liveRuntime).catch(() => resolve(liveRuntime))])
    if (normalize(privatePath) === normalize(livePath)) throw new Error('Candidate runtime cannot reuse the live runtime')
  }
  return {
    run,
    validateIsolation,
    load(source, slot, opts) {
      const input = buildSource(source)
      if (input.url) return run(['load', input.url, ...slotArgs(slot)], opts)
      return withInputFile(input.text, (file) => run(['load', '--file', file, ...slotArgs(slot)], opts))
    },
    export(slot, opts) { return run(['export', '--format', 'code', ...slotArgs(slot)], opts) },
    summary(slot, opts) { return run(['summary', '--full', ...slotArgs(slot)], opts) },
    inspect(text, opts) { return withInputFile(text, (file) => run(['item', 'inspect', '--file', file], opts)) },
    spec(spec, slot, opts) { return withInputFile(JSON.stringify(spec), (file) => run(['what-if', 'apply', '--spec-file', file, ...slotArgs(slot), '--apply'], opts)) },
  }
}

export function characterSourceId(source) {
  const value = buildSource(source)
  return createHash('sha256').update(value.url || value.text).digest('hex')
}

const cleanSkillLabel = (value) => typeof value === 'string' && value.trim() ? value.trim().slice(0, 160) : ''

export function skillChoices(skills) {
  const groups = Array.isArray(skills?.groups) ? skills.groups : []
  const details = Array.isArray(skills?.activeSkillDetails) ? skills.activeSkillDetails : []
  const mainIndex = skills?.mainSocketGroup
  return groups
    .filter(group => group && Number.isInteger(group.index) && group.index > 0 && group.enabled !== false && group.slotEnabled !== false)
    .map(group => {
      const detail = details.find(row => row && row.groupIndex === group.index && row.isMainGroup) || details.find(row => row && row.groupIndex === group.index)
      const en = cleanSkillLabel(detail?.name) || cleanSkillLabel(group.displayLabel) || cleanSkillLabel(group.label)
      const zh = cleanSkillLabel(detail?.nameZh) || cleanSkillLabel(group.displayLabelZh)
      const name = zh || en || `#${group.index}`
      return { index: group.index, name, nameEn: en || name, main: group.index === mainIndex }
    })
}

export function skillListRunner(pob, { verifyRuntime } = {}) {
  return async ({ source } = {}, opts = {}) => {
    await verifyRuntime?.()
    if (typeof source !== 'string' || !source.trim()) throw new Error('NO_BASELINE')
    await pob.load(source, 'compare', opts)
    const skills = await pob.run(['skills', '--target', 'compare'], opts)
    return { skills: skillChoices(skills) }
  }
}

export function skillRunner(pob, { verifyRuntime } = {}) {
  return async ({ source, groupIndex } = {}, opts = {}) => {
    await verifyRuntime?.()
    if (typeof source !== 'string' || !source.trim()) throw new Error('NO_BASELINE')
    if (!Number.isInteger(groupIndex) || groupIndex < 1 || groupIndex > 256) throw new Error('INVALID_SKILL_GROUP')
    await pob.load(source, 'compare', opts)
    let raw = await pob.run(['skills', '--target', 'compare'], opts)
    const available = Array.isArray(raw?.groups) ? raw.groups.filter(group => group && Number.isInteger(group.index) && group.index > 0 && group.enabled !== false && group.slotEnabled !== false) : []
    if (!available.some(group => group.index === groupIndex)) throw new Error('SKILL_GROUP_NOT_FOUND')
    if (raw.mainSocketGroup !== groupIndex) {
      try {
        await pob.run(['what-if', 'skill', '--main-socket-group', String(groupIndex), '--target', 'compare', '--apply'], opts)
      } catch (error) {
        if (error?.code !== 'POE2-NO-OP') throw error
      }
      raw = await pob.run(['skills', '--target', 'compare'], opts)
      if (raw?.mainSocketGroup !== groupIndex) throw new Error('SKILL_SWITCH_FAILED')
    }
    const summary = await pob.summary('compare', opts)
    const details = Array.isArray(raw?.activeSkillDetails) ? raw.activeSkillDetails : []
    const main = details.find(row => row && row.isMainGroup && row.groupIndex === raw.mainSocketGroup) || details.find(row => row && row.isMainGroup)
    const card = characterModel(summary, main?.nameZh || main?.name, main?.skillId)
    const exported = await pob.export('compare', opts)
    return { code: exported.code, summary: { ...summary, card }, skills: skillChoices(raw) }
  }
}


export function characterRunner(pob, { corrections = {}, correctionSourceId, requireCorrectionSource = false, verifyRuntime, league, resolveCharacterName = fetchWegameCharacterName } = {}) {
  return async ({ source, correctionsMode, questRewards } = {}, opts = {}) => {
    await verifyRuntime?.()
    if (correctionsMode && !['legacy', 'asImported', 'quests'].includes(correctionsMode)) throw new Error('POE2_INVALID_CORRECTION_MODE')
    const rewardsProvided = correctionsMode !== 'asImported' && questRewards !== undefined
    let rewardChoices = {}
    if (correctionsMode === 'quests') {
      if (questRewards === undefined || questRewards === null) throw new Error('QUEST_REWARDS_REQUIRED')
      rewardChoices = normalizeQuestRewards(questRewards, { allowEmpty: true })
    }
    const profile = {}
    if (correctionsMode === 'legacy') {
      if (!Object.keys(corrections).length) throw new Error('NO_CORRECTION_PROFILE')
      if ((requireCorrectionSource || correctionSourceId) && characterSourceId(source) !== correctionSourceId) throw new Error('CORRECTION_PROFILE_SOURCE_MISMATCH')
      if (Object.entries(corrections).some(([key, value]) => key === 'resistancePenalty' ? ![-60,-30,0].includes(value) : !/^quest(?:Act |Interlude )[\w\s'()&-]{1,180}$/.test(key) || !(value === true || typeof value === 'string' && value.trim() && value.length <= 400))) throw new Error('CORRECTION_PROFILE_INVALID')
      Object.assign(profile, corrections)
      if (rewardsProvided) {
        rewardChoices = normalizeQuestRewards(questRewards, { allowEmpty: true })
        for (const key of QUEST_REWARD_KEYS) delete profile[key]
        Object.assign(profile, rewardChoices)
      }
    }
    const pendingName = Promise.resolve().then(() => resolveCharacterName?.(source, { signal: opts.signal })).catch(() => null)
    const imported = await pob.load(source, 'compare', opts)
    let correctionLayer = { mode:'asImported' }
    if (correctionsMode === 'legacy' || correctionsMode === 'quests') {
      const read = () => pob.run(['config','--full','--target','compare'], opts)
      const effective = (config, key) => config.inputs?.[key] ?? config.vars?.[key]
      const unset = (value) => value == null || value === false || value === '' || value === 'None'
      const confirmed = correctionsMode === 'quests' ? rewardChoices : profile
      const targets = correctionsMode === 'quests'
        ? Object.fromEntries(QUEST_REWARD_KEYS.map(key => [key, rewardChoices[key] ?? 'None']))
        : (rewardsProvided ? { ...profile, ...Object.fromEntries(QUEST_REWARD_KEYS.map(key => [key, rewardChoices[key] ?? 'None'])) } : { ...profile })
      const overridable = (key) => correctionsMode === 'quests' || (rewardsProvided && QUEST_REWARD_KEYS.includes(key))
      const before = await read()
      const missing = [], alreadyPresent = []
      for (const [key,value] of Object.entries(targets)) {
        const existing = effective(before,key)
        if (value === 'None' ? unset(existing) : existing === value) alreadyPresent.push(key)
        else if (overridable(key) || key === 'resistancePenalty' || unset(existing)) missing.push([key,value])
        else throw new Error('CORRECTION_PROFILE_CONFLICT')
      }
      if (missing.length) {
        try { await pob.spec({ configVars:Object.fromEntries(missing) }, 'compare', opts) }
        catch (error) { if (error.code !== 'POE2-NO-OP') throw error }
      }
      const config = missing.length ? await read() : before
      const mismatches = Object.entries(targets).filter(([key, value]) => value === 'None' ? !unset(effective(config,key)) : effective(config,key) !== value)
      if (mismatches.length) throw new Error(`POE2_CORRECTION_MISMATCH (${mismatches.length})`)
      const counts = (keys) => keys.filter(key => Object.hasOwn(confirmed, key))
      correctionLayer = { mode: correctionsMode === 'quests' ? 'quests' : 'legacy', confirmed:{ ...confirmed }, alreadyPresent:counts(alreadyPresent), applied:counts(missing.map(([key])=>key)), ...(correctionsMode === 'legacy' && rewardsProvided ? { rewardsManaged:true } : {}) }
    }
    const summary = await pob.summary('compare', opts)
    const skills = await pob.run(['skills', '--target', 'compare'], opts)
    const details = Array.isArray(skills.activeSkillDetails) ? skills.activeSkillDetails : []
    const main = details.find(row => row.isMainGroup && row.groupIndex === skills.mainSocketGroup)
    const card = characterModel(summary, main?.nameZh || main?.name, main?.skillId)
    const exported = await pob.export('compare', opts)
    const versionStamp = summary.versionStamp || {}
    const characterName = cleanGameName(await pendingName)
    return {
      code: exported.code,
      summary: { ...summary, card },
      skills: skillChoices(skills),
      correctionLayer,
      warnings: filterQuestWarnings([...(Array.isArray(imported.warnings) ? imported.warnings : []), ...(correctionsMode === 'legacy' || correctionsMode === 'quests' ? [] : ['QUEST_CORRECTIONS_NOT_APPLIED'])], correctionLayer),
      provenance: {
        realm: 'cn', league, engine: 'pob2', engineBuild: versionStamp.pob2Version,
        gamePatch: versionStamp.gamePatch, dataVersion: versionStamp.treeVersion, scenario: correctionsMode === 'legacy' ? 'legacy-corrected' : correctionsMode === 'quests' ? 'quest-rewards' : 'as-imported',
      },
      ...(characterName ? { characterName } : {}),
    }
  }
}
