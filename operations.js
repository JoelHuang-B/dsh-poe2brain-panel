import { createHash, randomUUID } from 'node:crypto'
import { mkdir, mkdtemp, readFile, rename, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { QUEST_REWARD_KEYS, appliedQuestRewards, filterQuestWarnings, normalizeQuestRewards } from './quest-rewards.js'

const initialState = () => ({ schema: 1, baseline: null, drafts: {}, roster: [], questRewards: null })
const CHARACTER_LIMIT = 12
const CHARACTER_NAME_LIMIT = 24
const active = new Set(['queued', 'running', 'cancelling'])
const WORKSPACE_POOL_LIMIT = 20
const WORKSPACE_CRAFT_LIMIT = 8
const WORKSPACE_HISTORY_LIMIT = 16
const OFFER_FRESH_MS = 20 * 60 * 1000
const SHARED_RESULTS = new Set(['findGear', 'compareGear', 'planUpgrades', 'planCraft', 'compareBuilds', 'rankDraft', 'rankRunes', 'rankSupports', 'lookup', 'diagnose', 'spirit'])
const DRAFT_RESULT_KEYS = ['compareBuilds', 'rankDraft']
const DRAFT_ACTIONS = new Set(['createDraft', 'migrateLegacyDraft', 'editDraft', 'undoDraft'])
const sharedResultKey = (action) => action === 'readLastMarket' ? 'findGear' : action === 'continueCraft' ? 'planCraft' : (SHARED_RESULTS.has(action) ? action : null)
const cloneJson = (value) => structuredClone(value)
const sameJson = (a, b) => JSON.stringify(a) === JSON.stringify(b)
const nextWorkspace = (baselineId, previous) => ({ revision: (previous?.revision ?? 0) + 1, baselineId: baselineId ?? null, pool: [], crafts: [], results: {} })
const offerSources = new WeakMap()
export function registerOfferSource(actions, lookup) {
  if (actions && (typeof actions === 'object' || typeof actions === 'function') && typeof lookup === 'function') offerSources.set(actions, lookup)
}
const offerExpired = (offer, now) => Boolean(offer) && typeof offer === 'object' && Number.isFinite(offer.queriedAt) && now - offer.queriedAt > OFFER_FRESH_MS
const stripComputedOffer = (item) => {
  if (!item || typeof item !== 'object') return item
  const { expired, ...rest } = item
  return rest
}
const sanitizeCandidates = (value) => Array.isArray(value)
  ? value.slice(0, WORKSPACE_POOL_LIMIT).filter(item => item && typeof item === 'object' && !Array.isArray(item) && typeof item.id === 'string' && item.id.length > 0 && item.id.length <= 200).map(item => cloneJson(stripComputedOffer(item)))
  : []
const sanitizeCrafts = (value) => Array.isArray(value)
  ? value.slice(0, WORKSPACE_CRAFT_LIMIT).filter(item => item && typeof item === 'object' && !Array.isArray(item) && typeof item.planId === 'string' && item.planId.length > 0 && item.planId.length <= 200).map(cloneJson)
  : []
const mergeCrafts = (baseCrafts, ourCrafts, theirCrafts) => {
  const base = Array.isArray(baseCrafts) ? baseCrafts : []
  const ours = Array.isArray(ourCrafts) ? ourCrafts : []
  const theirs = Array.isArray(theirCrafts) ? theirCrafts : []
  const byPlan = (list) => new Map(list.filter(item => item && item.planId != null).map(item => [item.planId, item]))
  const baseMap = byPlan(base)
  const theirMap = byPlan(theirs)
  const removedByThem = new Set([...baseMap.keys()].filter(id => !theirMap.has(id)))
  const merged = ours.filter(item => item && !removedByThem.has(item.planId))
  for (const item of theirs) {
    if (!item || item.planId == null) continue
    const index = merged.findIndex(existing => existing.planId === item.planId)
    if (index >= 0) {
      const baseItem = baseMap.get(item.planId)
      if (baseItem && sameJson(merged[index], baseItem)) merged[index] = cloneJson(item)
      continue
    }
    if (baseMap.has(item.planId)) continue
    if (merged.length >= WORKSPACE_CRAFT_LIMIT) break
    merged.push(cloneJson(item))
  }
  return merged.slice(0, WORKSPACE_CRAFT_LIMIT)
}
const PLAN_METRIC_KEYS = ['dps','ehp','life','es','spirit','spiritTotal','physicalHit','fireHit','coldHit','lightningHit','chaosHit','fire','cold','lightning','chaos','str','dex','int']
const PLAN_SLOTS = ['Weapon 1','Weapon 2','Helmet','Body Armour','Gloves','Boots','Amulet','Ring 1','Ring 2','Belt']
const PLAN_TIER_LIMIT = 6
const PLAN_ACTION_LIMIT = 16
const invalidPlan = () => { throw new Error('INVALID_ACTION_ARGUMENT') }
const planString = (value, max, required = false) => {
  if (value == null || value === '') { if (required) invalidPlan(); return '' }
  if (typeof value !== 'string') invalidPlan()
  const text = value.trim()
  if (!text || text.length > max) invalidPlan()
  return text
}
const planStrings = (value, maxItems, maxChars) => {
  if (value == null) return []
  if (!Array.isArray(value) || value.length > maxItems) invalidPlan()
  return value.map(item => planString(item, maxChars, true))
}
const planPrice = (value) => {
  if (value == null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value)) invalidPlan()
  if (typeof value.amount !== 'number' || !Number.isFinite(value.amount) || value.amount < 0 || value.amount > 1_000_000_000) invalidPlan()
  return { amount: value.amount, currency: planString(value.currency, 24, true) }
}
const planMarketLink = (value) => {
  if (value == null) return null
  if (!value || typeof value !== 'object' || Array.isArray(value) || typeof value.url !== 'string' || value.url.length > 500) invalidPlan()
  if (!/^https:\/\/(?:poe\.game\.qq\.com|www\.pathofexile\.com)\//.test(value.url)) invalidPlan()
  return { kind: value.kind === 'listing' ? 'listing' : 'search', url: value.url }
}
const planAction = (raw, planId, index) => {
  if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalidPlan()
  const slot = planString(raw.slot, 24, true)
  if (!PLAN_SLOTS.includes(slot)) invalidPlan()
  const action = {
    id: raw.id == null ? `${planId}-a${index + 1}` : planString(raw.id, 80, true),
    kind: raw.kind === 'craft' ? 'craft' : 'buy',
    slot,
    name: planString(raw.name, 120, true),
  }
  const price = planPrice(raw.price)
  if (price) action.price = price
  const replaces = planString(raw.replaces, 120)
  if (replaces) action.replaces = replaces
  const why = planString(raw.why, 400)
  if (why) action.why = why
  const link = planMarketLink(raw.marketLink)
  if (link) action.marketLink = link
  return action
}

function validSkillList(value) {
  return Array.isArray(value) && value.length <= 256 && value.every(item => item && typeof item === 'object'
    && Number.isInteger(item.index) && item.index > 0 && item.index <= 256
    && typeof item.name === 'string' && item.name.trim().length > 0 && item.name.length <= 160
    && typeof item.nameEn === 'string' && item.nameEn.length <= 160
    && typeof item.main === 'boolean')
}

function validCachedSkill(value) {
  return Boolean(value) && typeof value === 'object' && !Array.isArray(value)
    && typeof value.code === 'string' && value.code.length > 0 && value.code.length <= 2_000_000
    && Boolean(value.summary) && typeof value.summary === 'object' && !Array.isArray(value.summary) && value.summary.ok !== false
}

function validSkillCache(value) {
  if (value === undefined) return true
  if (!value || typeof value !== 'object' || Array.isArray(value)) return false
  const entries = Object.entries(value)
  return entries.length <= 64 && entries.every(([key, item]) => {
    if (!/^\d+$/.test(key)) return false
    const index = Number(key)
    return Number.isInteger(index) && index >= 1 && index <= 256 && validCachedSkill(item)
  })
}

function checkState(value) {
  if (!value || value.schema !== 1 || !value.drafts || Array.isArray(value.drafts) || typeof value.drafts !== 'object') {
    throw new Error('Invalid companion state schema')
  }
  if (value.roster !== undefined) {
    if (!Array.isArray(value.roster) || value.roster.length > 32) throw new Error('Invalid companion state schema')
    for (const entry of value.roster) {
      if (!entry || typeof entry !== 'object' || typeof entry.id !== 'string' || !entry.baseline || typeof entry.baseline !== 'object') {
        throw new Error('Invalid companion state schema')
      }
      if (entry.baseline.skills !== undefined && !validSkillList(entry.baseline.skills)) {
        throw new Error('Invalid companion state schema')
      }
      if (entry.skillCache !== undefined && !validSkillCache(entry.skillCache)) {
        throw new Error('Invalid companion state schema')
      }
      if (entry.acknowledgedWarnings !== undefined && (!Array.isArray(entry.acknowledgedWarnings) || entry.acknowledgedWarnings.some(item => typeof item !== 'string'))) {
        throw new Error('Invalid companion state schema')
      }
      if (entry.nameManual !== undefined && typeof entry.nameManual !== 'boolean') {
        throw new Error('Invalid companion state schema')
      }
    }
  }
  if (value.questRewards !== undefined && value.questRewards !== null) {
    try { normalizeQuestRewards(value.questRewards, { allowEmpty: true }) }
    catch { throw new Error('Invalid companion state schema') }
  }
  if (value.baseline?.skills !== undefined && !validSkillList(value.baseline.skills)) {
    throw new Error('Invalid companion state schema')
  }
  return value
}

function characterName(value) {
  if (value === null) return null
  if (typeof value !== 'string') throw new Error('INVALID_CHARACTER_NAME')
  const name = value.trim().replace(/\s+/g, ' ')
  if (!name) return null
  if (name.length > CHARACTER_NAME_LIMIT || /[\u0000-\u001f\u007f]/.test(name)) throw new Error('INVALID_CHARACTER_NAME')
  return name
}

function gameName(value) {
  try { return characterName(value) } catch { return null }
}

function sourceDigest(source) {
  return typeof source === 'string' && source ? createHash('sha256').update(source).digest('hex') : null
}

function characterEntry(entry) {
  const build = entry.baseline?.summary?.card?.build || entry.baseline?.summary?.build || {}
  return {
    id: entry.id,
    name: entry.name ?? null,
    className: build.className || null,
    ascendClassName: build.ascendClassName || null,
    classNameZh: build.classNameZh || null,
    ascendClassNameZh: build.ascendClassNameZh || null,
    level: build.level ?? null,
    importedAt: entry.baseline?.provenance?.importedAt ?? null,
  }
}

function rosterOf(state) {
  return Array.isArray(state.roster) ? state.roster.map(entry => ({ ...entry })) : []
}

// Older state files only had a single baseline. Register it as the first character lazily.
function withActiveEntry(roster, state) {
  const activeId = state.baseline?.provenance?.baselineId
  if (!activeId || roster.some(entry => entry.baseline?.provenance?.baselineId === activeId)) return roster
  roster.unshift({ id: activeId, name: null, sourceHash: sourceDigest(state.character?.source), baseline: state.baseline })
  return roster
}

// This store has one writer per Host instance. Do not share its directory among multiple Hosts.
function stateQueue(read, write) {
  let pending = Promise.resolve()
  return {
    read: () => pending.then(read),
    update(mutator) {
      const result = pending.then(async () => {
        const next = checkState(await mutator(await read()))
        await write(next)
        return structuredClone(next)
      })
      pending = result.catch(() => {})
      return result
    },
  }
}

export function memoryState() {
  let current = initialState()
  return stateQueue(async () => structuredClone(current), async (value) => { current = structuredClone(value) })
}

export function fileState(root) {
  if (!isAbsolute(root)) throw new Error('Companion state path must be absolute')
  const file = join(root, 'state-v1.json')
  return stateQueue(async () => {
    try { return checkState(JSON.parse(await readFile(file, 'utf8'))) }
    catch (error) { if (error.code === 'ENOENT') return initialState(); throw error }
  }, async (value) => {
    await mkdir(root, { recursive: true, mode: 0o700 })
    const staging = join(root, `state-${randomUUID()}.tmp`)
    try {
      await writeFile(staging, JSON.stringify(value), { encoding: 'utf8', flag: 'wx', mode: 0o600 })
      await rename(staging, file)
    } finally { await rm(staging, { force: true }) }
  })
}

export async function withInputFile(text, use, { maxBytes = 2 * 1024 * 1024 } = {}) {
  if (typeof text !== 'string' || !text.trim() || text.includes('\0') || Buffer.byteLength(text, 'utf8') > maxBytes) {
    throw new Error('Invalid or oversized input text')
  }
  const root = await mkdtemp(join(tmpdir(), 'p2-companion-'))
  const file = join(root, 'input.txt')
  try {
    await writeFile(file, text, { encoding: 'utf8', flag: 'wx', mode: 0o600 })
    return await use(file)
  } finally { await rm(root, { force: true, recursive: true }) }
}

function publicBaseline(baseline, readAt, legacyConfigured, capabilities) {
  if (!baseline) return { status: 'unavailable', data: null, warnings: ['NO_BASELINE'], provenance: { readAt }, legacyConfigured, capabilities, questRewards: {}, skills: null }
  const layer=baseline.correctionLayer
  const corrections = layer?.mode==='legacy' || layer?.mode==='quests'
    ? { alreadyPresent: Array.isArray(layer.alreadyPresent) ? layer.alreadyPresent.length : 0, applied: Array.isArray(layer.applied) ? layer.applied.length : 0 }
    : null
  return { status: 'ok', data: baseline.summary, warnings: filterQuestWarnings(baseline.warnings, layer), provenance: { ...baseline.provenance, readAt }, legacyConfigured, capabilities,
    corrections, questRewards: appliedQuestRewards(layer), skills: Array.isArray(baseline.skills) ? baseline.skills : null }
}

function publicSnapshot(baseline, character, readAt, legacyConfigured, capabilities, roster = []) {
  const base = publicBaseline(baseline, readAt, legacyConfigured, capabilities)
  const activeId = baseline?.provenance?.baselineId
  const rows = roster
    .map(entry => ({ entry, baselineId: entry?.baseline?.provenance?.baselineId }))
    .filter(row => row.baselineId)
  const characters = rows.map(({ entry, baselineId }, index) => ({
    ...characterEntry(entry),
    active: Boolean(activeId) && baselineId === activeId && !rows.slice(0, index).some(row => row.baselineId === activeId),
  }))
  if (activeId && !characters.some(row => row.active)) {
    characters.unshift({ ...characterEntry({ id: activeId, name: null, baseline }), active: true })
  }
  const activeRow = rows.find(({ baselineId }) => baselineId === activeId)
  const acknowledgedWarnings = Array.isArray(activeRow?.entry?.acknowledgedWarnings) ? activeRow.entry.acknowledgedWarnings : []
  return { ...base, characters, acknowledgedWarnings }
}

// CLI diagnostics may echo their input URL. Keep it out of both persisted and public legacy snapshots.
function redactLegacySource(value, source) {
  if (typeof value === 'string') return value.replaceAll(source, '[source omitted]')
  if (Array.isArray(value)) return value.map(entry => redactLegacySource(entry, source))
  if (value && typeof value === 'object') return Object.fromEntries(Object.entries(value).map(([key, entry]) => [redactLegacySource(key, source), redactLegacySource(entry, source)]))
  return value
}

function makeBaseline(result, importedAt, characterSource) {
  if (!result || typeof result.code !== 'string' || !result.code || !result.summary || result.summary.ok === false) {
    throw new Error('Unable to verify corrected baseline')
  }
  const { realm, league, engine, engineBuild, gamePatch, dataVersion, scenario } = result.provenance || {}
  const baselineId = createHash('sha256').update(JSON.stringify([result.code, realm, league, engine, engineBuild, gamePatch, dataVersion, scenario])).digest('hex')
  return {
    code: result.code,
    summary: result.summary,
    warnings: Array.isArray(result.warnings) ? result.warnings : [],
    correctionLayer: result.correctionLayer || { mode:'asImported' },
    ...(Array.isArray(result.skills) ? { skills: result.skills } : {}),
    provenance: { realm, league, engine, engineBuild, gamePatch, dataVersion, scenario, baselineId, importedAt, characterSource },
  }
}

export function createOperations({ runners = {}, state = memoryState(), actions = {}, clock = Date.now, capabilities = {} } = {}) {
  const jobs = new Map()
  const completion = new Map()
  const legacyConfigured = typeof runners.legacySource === 'function'
  let workspace = { revision: 0, baselineId: null, pool: [], crafts: [], results: {} }
  const history = new Map()
  let bootJobId
  let closed = false
  let tail = Promise.resolve()
  const serial = (work) => {
    const outcome = tail.then(work)
    tail = outcome.catch(() => {})
    return outcome
  }
  const status = (id) => {
    const job = jobs.get(id)
    if (!job) return null
    const { controller, ...snapshot } = job
    return structuredClone(snapshot)
  }
  const baselineIdOf = (saved) => saved?.baseline?.provenance?.baselineId ?? null
  const rememberWorkspace = () => {
    history.set(workspace.revision, cloneJson({ pool: workspace.pool, crafts: workspace.crafts, results: workspace.results }))
    while (history.size > WORKSPACE_HISTORY_LIMIT) history.delete(history.keys().next().value)
  }
  const ensureWorkspace = (saved) => {
    const activeId = baselineIdOf(saved)
    if (workspace.baselineId !== activeId) {
      workspace = nextWorkspace(activeId, workspace)
      history.clear()
      rememberWorkspace()
    }
    return workspace
  }
  const commitWorkspace = (saved, change) => {
    ensureWorkspace(saved)
    const previous = workspace
    const next = { revision: previous.revision, baselineId: previous.baselineId, pool: previous.pool, crafts: previous.crafts, results: previous.results }
    change(next)
    if (!sameJson([next.pool, next.crafts, next.results], [previous.pool, previous.crafts, previous.results])) {
      workspace = { ...next, revision: previous.revision + 1 }
      rememberWorkspace()
    }
    return workspace
  }
  const decoratePool = () => {
    const now = clock()
    return workspace.pool.map(item => ({ ...cloneJson(stripComputedOffer(item)), expired: offerExpired(item, now) }))
  }
  const workspaceView = () => cloneJson({ revision: workspace.revision, baselineId: workspace.baselineId, pool: decoratePool(), crafts: workspace.crafts, results: workspace.results })
  const workspaceAck = (merged = false) => ({ baselineId: workspace.baselineId, revision: workspace.revision, pool: decoratePool(), crafts: cloneJson(workspace.crafts), merged: merged === true })
  const workspaceSummary = () => ({
    revision: workspace.revision, baselineId: workspace.baselineId, pool: decoratePool(), crafts: cloneJson(workspace.crafts),
    results: Object.fromEntries(Object.entries(workspace.results).map(([key, value]) => [key, { status: value?.status ?? null, warnings: Array.isArray(value?.warnings) ? value.warnings : [], provenance: value?.provenance ?? null }])),
  })
  const recordSharedResult = (saved, action, result, { source = 'sidebar' } = {}) => {
    const key = sharedResultKey(action)
    if (!key || !result) return
    const savedId = baselineIdOf(saved)
    const resultId = result.provenance?.baselineId
    if (!savedId || resultId && resultId !== savedId) return
    const stored = cloneJson(result)
    stored.provenance = { ...(stored.provenance || {}), source: source === 'ai' ? 'ai' : 'sidebar', sharedAt: clock() }
    commitWorkspace(saved, (next) => {
      if (sameJson(next.results[key], stored)) return
      next.results = { ...next.results, [key]: stored }
    })
  }
  const clearWorkspaceResults = (saved, keys) => {
    commitWorkspace(saved, (next) => {
      if (!keys.some(key => next.results[key] != null)) return
      next.results = Object.fromEntries(Object.entries(next.results).filter(([key]) => !keys.includes(key)))
    })
  }
  const snapshot = (saved) => publicSnapshot(saved.baseline, saved.character, clock(), legacyConfigured || runners.retainLegacySource === true && Boolean(saved.character?.source), capabilities, saved.roster)
  const getWorkspace = async () => {
    ensureWorkspace(await state.read())
    return workspaceView()
  }
  const getWorkspaceRevision = async () => {
    ensureWorkspace(await state.read())
    return { baselineId: workspace.baselineId, revision: workspace.revision }
  }
  const syncWorkspace = async (input = {}) => {
    const saved = await state.read()
    ensureWorkspace(saved)
    const activeId = baselineIdOf(saved)
    if (!activeId || input?.baselineId !== activeId) return workspaceAck(false)
    if (!Number.isInteger(input?.revision) || input.revision < 0) throw new Error('INVALID_WORKSPACE_UPDATE')
    if (input.revision > workspace.revision) throw new Error('WORKSPACE_REVISION_CONFLICT')
    const pool = sanitizeCandidates(input.pool)
    const crafts = sanitizeCrafts(input.crafts)
    if (input.revision === workspace.revision) {
      commitWorkspace(saved, (next) => {
        if (!sameJson(next.pool, pool)) next.pool = pool
        if (!sameJson(next.crafts, crafts)) next.crafts = crafts
      })
      return workspaceAck(false)
    }
    const base = history.get(input.revision)
    if (!base) throw new Error('WORKSPACE_REVISION_CONFLICT')
    const basePool = Array.isArray(base.pool) ? base.pool : []
    const baseIds = new Set(basePool.map(item => item.id))
    const ourIds = new Set(workspace.pool.map(item => item.id))
    const theirIds = new Set(pool.map(item => item.id))
    const removedByThem = new Set(basePool.filter(item => !theirIds.has(item.id)).map(item => item.id))
    const mergedPool = workspace.pool.filter(item => !removedByThem.has(item.id))
    for (const item of pool) {
      if (baseIds.has(item.id) || ourIds.has(item.id)) continue
      if (mergedPool.some(existing => existing.id === item.id)) continue
      mergedPool.push(cloneJson(stripComputedOffer(item)))
    }
    if (mergedPool.length > WORKSPACE_POOL_LIMIT) throw new Error('CANDIDATE_POOL_LIMIT_REACHED')
    const mergedCrafts = mergeCrafts(base.crafts, workspace.crafts, crafts)
    commitWorkspace(saved, (next) => {
      if (!sameJson(next.pool, mergedPool)) next.pool = mergedPool
      if (!sameJson(next.crafts, mergedCrafts)) next.crafts = mergedCrafts
    })
    return workspaceAck(true)
  }
  const updatePool = async ({ baselineId, add, remove, clear, pruneExpired } = {}) => {
    const saved = await state.read()
    const activeId = baselineIdOf(saved)
    if (!activeId || baselineId !== activeId) throw new Error('BASELINE_CHANGED_OR_MISSING')
    ensureWorkspace(saved)
    if (add !== undefined && !Array.isArray(add) || remove !== undefined && !Array.isArray(remove) || clear !== undefined && typeof clear !== 'boolean' || pruneExpired !== undefined && typeof pruneExpired !== 'boolean') throw new Error('INVALID_WORKSPACE_UPDATE')
    const known = new Map()
    const latest = workspace.results.findGear?.data?.offers
    let live = []
    const lookup = offerSources.get(actions)
    if (typeof lookup === 'function') {
      try { live = lookup({ baselineId: activeId, now: clock() }) || [] } catch { live = [] }
    }
    for (const offer of [...workspace.pool, ...(Array.isArray(latest) ? latest : []), ...(Array.isArray(live) ? live : [])]) {
      if (offer && typeof offer === 'object' && typeof offer.id === 'string') known.set(offer.id, stripComputedOffer(offer))
    }
    const ids = (list, label) => [...new Set((list || []).map(item => {
      const id = typeof item === 'string' ? item : item?.id
      if (typeof id !== 'string' || !id || id.length > 200) throw new Error('INVALID_WORKSPACE_UPDATE')
      return id
    }))].slice(0, WORKSPACE_POOL_LIMIT)
    const addIds = ids(add, 'add')
    const removeIds = new Set(ids(remove, 'remove'))
    const now = clock()
    let pool = (clear === true ? [] : workspace.pool.filter(item => !removeIds.has(item.id))).slice(0, WORKSPACE_POOL_LIMIT)
    if (pruneExpired === true) pool = pool.filter(item => !offerExpired(item, now))
    for (const id of addIds) {
      if (removeIds.has(id)) continue
      if (pool.some(item => item.id === id)) continue
      const offer = known.get(id)
      if (!offer) throw new Error('OFFER_NOT_FOUND')
      if (offerExpired(offer, now)) throw new Error('OFFER_EXPIRED_OR_NOT_SIMULATABLE')
      if (pool.length >= WORKSPACE_POOL_LIMIT) throw new Error('CANDIDATE_POOL_LIMIT_REACHED')
      pool.push(cloneJson(stripComputedOffer(offer)))
    }
    commitWorkspace(saved, (next) => { next.pool = pool })
    return workspaceAck(false)
  }
  const recordUpgradePlan = async (input = {}) => {
    const saved = await state.read()
    const activeId = baselineIdOf(saved)
    if (!activeId || !input || typeof input !== 'object' || Array.isArray(input) || input.baselineId !== activeId) throw new Error('BASELINE_CHANGED_OR_MISSING')
    let size = 0
    try { size = JSON.stringify(input).length } catch { invalidPlan() }
    if (size > 150000) invalidPlan()
    const scenario = input.scenario == null ? 'map' : planString(input.scenario, 20, true)
    if (scenario !== 'map' && scenario !== 'boss') invalidPlan()
    const title = planString(input.title, 120)
    const summary = planString(input.summary, 800)
    const method = planString(input.method, 200)
    const notes = planStrings(input.notes, 10, 600)
    const league = input.league == null ? (saved.baseline?.provenance?.league ?? '') : planString(input.league, 80, true)
    const currency = input.currency == null ? 'exalted' : planString(input.currency, 24, true)
    const baseMetrics = {}
    if (input.baseMetrics != null) {
      if (typeof input.baseMetrics !== 'object' || Array.isArray(input.baseMetrics)) invalidPlan()
      for (const [key, value] of Object.entries(input.baseMetrics)) {
        if (!PLAN_METRIC_KEYS.includes(key)) invalidPlan()
        if (typeof value !== 'number' || !Number.isFinite(value)) invalidPlan()
        baseMetrics[key] = value
      }
    }
    if (!Array.isArray(input.plans) || input.plans.length < 1 || input.plans.length > PLAN_TIER_LIMIT) invalidPlan()
    const usedIds = new Set()
    const plans = input.plans.map((raw, index) => {
      if (!raw || typeof raw !== 'object' || Array.isArray(raw)) invalidPlan()
      const label = planString(raw.label, 80, true)
      const id = raw.id == null ? `tier-${index + 1}` : planString(raw.id, 60, true)
      if (usedIds.has(id)) invalidPlan()
      usedIds.add(id)
      const knownCost = raw.knownCost == null ? null : raw.knownCost
      if (knownCost !== null && (typeof knownCost !== 'number' || !Number.isFinite(knownCost) || knownCost < 0 || knownCost > 1_000_000_000)) invalidPlan()
      if (!Array.isArray(raw.actions) || raw.actions.length < 1 || raw.actions.length > PLAN_ACTION_LIMIT) invalidPlan()
      const actions = raw.actions.map((action, i) => planAction(action, id, i))
      if (!raw.metrics || typeof raw.metrics !== 'object' || Array.isArray(raw.metrics)) invalidPlan()
      const metrics = {}
      for (const [key, value] of Object.entries(raw.metrics)) {
        if (!PLAN_METRIC_KEYS.includes(key)) invalidPlan()
        const object = value && typeof value === 'object' && !Array.isArray(value)
        const before = object && value.before !== undefined ? value.before : baseMetrics[key]
        const after = object ? value.after : value
        if (typeof before !== 'number' || !Number.isFinite(before) || typeof after !== 'number' || !Number.isFinite(after)) invalidPlan()
        const delta = after - before
        metrics[key] = { before, after, delta, percent: before === 0 ? null : (delta / Math.abs(before)) * 100 }
      }
      if (!Object.keys(metrics).length) invalidPlan()
      return {
        id, label, kind: 'buy', budgetFit: 'within', recommended: raw.recommended === true,
        ...(knownCost !== null ? { knownCost } : {}), actions, notes: planStrings(raw.notes, 8, 600),
        result: { mode: 'gear', comparable: true, metrics },
      }
    })
    const chosen = Math.max(0, plans.findIndex(plan => plan.recommended))
    plans.forEach((plan, index) => { plan.recommended = index === chosen })
    const costs = plans.map(plan => plan.knownCost).filter(cost => typeof cost === 'number')
    const amount = costs.length ? Math.max(...costs) : 0
    const result = {
      status: 'ok', warnings: [],
      provenance: { ...(saved?.baseline?.provenance || {}), baselineId: activeId, scenario, ...(league ? { league } : {}), queriedAt: clock() },
      data: {
        origin: 'ai-verified', title, summary, method, notes, currency,
        budget: { amount, currency }, plans, recommendation: plans[chosen],
        bestSingle: null, bestCombination: null, evaluated: plans.length, bounded: true, ...(league ? { league } : {}),
      },
    }
    recordSharedResult(saved, 'planUpgrades', result, { source: 'ai' })
    if (workspace.results.planUpgrades?.data?.origin !== 'ai-verified') throw new Error('INVALID_ACTION_ARGUMENT')
    return { recorded: true, resultKey: 'planUpgrades', baselineId: activeId, revision: workspace.revision }
  }
  const refresh = async (input, { signal, characterSource = 'manual' } = {}) => {
    if (typeof runners.refresh !== 'function') throw new Error('Character import is unavailable')
    const nameGiven = input != null && Object.hasOwn(input, 'name')
    const name = nameGiven ? characterName(input.name) : undefined
    const sourceHash = sourceDigest(input?.source)
    let effectiveInput = input
    if (input?.correctionsMode === 'legacy' && !Object.hasOwn(input, 'questRewards')) {
      const saved = await state.read()
      if (saved.questRewards !== null && saved.questRewards !== undefined) effectiveInput = { ...input, questRewards: saved.questRewards }
    }
    let result = await runners.refresh(effectiveInput, { signal })
    if (result && typeof input?.source === 'string' && /^(?:https:\/\/|e[AJN]|<)/i.test(input.source.trim())) {
      result = { ...result, summary: redactLegacySource(result.summary, input.source), warnings: redactLegacySource(result.warnings, input.source) }
    }
    const autoName = nameGiven ? null : gameName(result?.characterName)
    const baseline = makeBaseline(result, clock(), characterSource)
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      const roster = withActiveEntry(rosterOf(prev), prev)
      const previousActiveId = prev.baseline?.provenance?.baselineId
      const activeIndex = previousActiveId ? roster.findIndex(entry => entry.baseline?.provenance?.baselineId === previousActiveId) : -1
      let index = -1
      if (!input?.newCharacter) {
        if (typeof input?.characterId === 'string') index = roster.findIndex(entry => entry.id === input.characterId)
        else {
          if (sourceHash) index = roster.findIndex(entry => entry.sourceHash === sourceHash)
          if (index === -1 && activeIndex !== -1 && prev.baseline?.provenance?.characterSource === characterSource) index = activeIndex
        }
      }
      if (index === -1) {
        if (roster.length >= CHARACTER_LIMIT) throw new Error('CHARACTER_LIMIT_REACHED')
        const entry = { id: randomUUID(), name: nameGiven ? name : autoName, nameManual: nameGiven, sourceHash, baseline }
        roster.unshift(entry)
      } else {
        const entry = roster[index]
        const previousManual = entry.nameManual === true || (entry.nameManual === undefined && entry.name != null)
        const manual = nameGiven || previousManual
        const nextName = nameGiven ? name : (previousManual ? (entry.name ?? null) : (autoName ?? entry.name ?? null))
        const nextEntry = { ...entry, name: nextName, nameManual: manual, sourceHash: sourceHash ?? entry.sourceHash ?? null, baseline }
        delete nextEntry.skillCache
        roster[index] = nextEntry
      }
      const character = characterSource === 'legacy' && runners.retainLegacySource === true
        ? { source:input.source, migratedAt:prev.character?.migratedAt ?? baseline.provenance.importedAt }
        : prev.character
      return { ...prev, baseline, roster, ...(character ? { character } : {}) }
    })
    return snapshot(saved)
  }
  const applyQuestRewards = async ({ choices } = {}, { signal } = {}) => {
    signal?.throwIfAborted()
    const rewards = normalizeQuestRewards(choices, { allowEmpty: true })
    const currentState = await state.read()
    const previous = currentState.baseline
    if (!previous?.code) throw new Error('NO_BASELINE')
    const previousId = previous.provenance?.baselineId
    const result = await runners.refresh({ source: previous.code, correctionsMode: 'quests', questRewards: rewards }, { signal })
    if (!result || result.correctionLayer?.mode !== 'quests') throw new Error('QUEST_REWARD_UPDATE_FAILED')
    let layer = result.correctionLayer
    let scenario = result.provenance?.scenario
    if (previous.correctionLayer?.mode === 'legacy' && previous.correctionLayer.confirmed && typeof previous.correctionLayer.confirmed === 'object') {
      const base = {}
      for (const [key, value] of Object.entries(previous.correctionLayer.confirmed)) {
        if (!QUEST_REWARD_KEYS.includes(key)) base[key] = value
      }
      const confirmed = { ...base, ...rewards }
      const appliedNow = new Set(Array.isArray(layer.applied) ? layer.applied : [])
      layer = {
        mode: 'legacy',
        confirmed,
        alreadyPresent: Object.keys(confirmed).filter(key => !appliedNow.has(key)),
        applied: Object.keys(confirmed).filter(key => appliedNow.has(key)),
        rewardsManaged: true,
      }
      scenario = 'legacy-corrected'
    } else {
      layer = { ...layer, confirmed: { ...rewards } }
      scenario = 'quest-rewards'
    }
    const nextBaseline = makeBaseline({ ...result, correctionLayer: layer, provenance: { ...result.provenance, scenario } }, clock(), previous.provenance?.characterSource || 'manual')
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      if (prev.baseline?.provenance?.baselineId !== previousId) throw new Error('BASELINE_CHANGED')
      const roster = withActiveEntry(rosterOf(prev), prev)
      const activeId = prev.baseline?.provenance?.baselineId
      const index = roster.findIndex(entry => entry.baseline?.provenance?.baselineId === activeId)
      if (index === -1) throw new Error('CHARACTER_NOT_FOUND')
      const nextEntry = { ...roster[index], baseline: nextBaseline }
      delete nextEntry.skillCache
      roster[index] = nextEntry
      return { ...prev, baseline: nextBaseline, roster, questRewards: rewards }
    })
    return snapshot(saved)
  }
  const refreshLegacy = async ({ onlyIfEmpty, useConfirmedCorrections } = {}, { signal } = {}) => {
    const currentState = await state.read()
    const { baseline, character } = currentState
    if (onlyIfEmpty === true && baseline) return snapshot(currentState)
    signal?.throwIfAborted()
    const copied = runners.retainLegacySource === true && character?.source
    if (!copied && !legacyConfigured) throw new Error('LEGACY_CHARACTER_NOT_CONFIGURED')
    const source = copied || await runners.legacySource()
    signal?.throwIfAborted()
    const correctionsMode = !onlyIfEmpty && runners.legacyCorrections === true && (useConfirmedCorrections === true || useConfirmedCorrections === undefined && baseline?.provenance.characterSource==='legacy' && baseline.correctionLayer?.mode==='legacy') ? 'legacy' : 'asImported'
    return refresh({ source, correctionsMode }, { signal, characterSource: 'legacy' })
  }
  const switchCharacter = async ({ id } = {}, { signal } = {}) => {
    signal?.throwIfAborted()
    if (typeof id !== 'string' || !id) throw new Error('CHARACTER_NOT_FOUND')
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      const roster = withActiveEntry(rosterOf(prev), prev)
      const entry = roster.find(item => item.id === id)
      if (!entry) throw new Error('CHARACTER_NOT_FOUND')
      return { ...prev, baseline: entry.baseline, roster }
    })
    return snapshot(saved)
  }
  const renameCharacter = async ({ id, name } = {}, { signal } = {}) => {
    signal?.throwIfAborted()
    const next = characterName(name)
    if (!next) throw new Error('INVALID_CHARACTER_NAME')
    if (typeof id !== 'string' || !id) throw new Error('CHARACTER_NOT_FOUND')
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      const roster = withActiveEntry(rosterOf(prev), prev)
      const index = roster.findIndex(item => item.id === id)
      if (index === -1) throw new Error('CHARACTER_NOT_FOUND')
      roster[index] = { ...roster[index], name: next, nameManual: true }
      return { ...prev, roster }
    })
    return snapshot(saved)
  }
  const acknowledgeWarnings = async ({ warnings } = {}, { signal } = {}) => {
    signal?.throwIfAborted()
    const items = Array.isArray(warnings)
      ? [...new Set(warnings.filter(item => typeof item === 'string' && item.trim()).map(item => item.trim()))].slice(0, 32)
      : []
    if (!items.length) return snapshot(await state.read())
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      const roster = withActiveEntry(rosterOf(prev), prev)
      const activeId = prev.baseline?.provenance?.baselineId
      const index = roster.findIndex(entry => entry.baseline?.provenance?.baselineId === activeId)
      if (index === -1) throw new Error('CHARACTER_NOT_FOUND')
      const known = Array.isArray(roster[index].acknowledgedWarnings) ? roster[index].acknowledgedWarnings : []
      const merged = [...new Set([...known, ...items])].slice(-64)
      roster[index] = { ...roster[index], acknowledgedWarnings: merged }
      return { ...prev, roster }
    })
    return snapshot(saved)
  }
  const listSkills = async ({ baselineId } = {}, { signal } = {}) => {
    signal?.throwIfAborted()
    const currentState = await state.read()
    const previous = currentState.baseline
    if (!previous?.code) throw new Error('NO_BASELINE')
    if (baselineId !== undefined && baselineId !== previous.provenance?.baselineId) throw new Error('BASELINE_CHANGED')
    if (Array.isArray(previous.skills)) return snapshot(currentState)
    if (typeof runners.listSkills !== 'function') throw new Error('SKILL_LIST_UNAVAILABLE')
    const result = await runners.listSkills({ source: previous.code }, { signal })
    if (!result || !validSkillList(result.skills)) throw new Error('SKILL_LIST_FAILED')
    const previousId = previous.provenance?.baselineId
    const nextBaseline = { ...previous, skills: result.skills }
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      if (prev.baseline?.provenance?.baselineId !== previousId) throw new Error('BASELINE_CHANGED')
      const roster = withActiveEntry(rosterOf(prev), prev)
      const activeId = prev.baseline?.provenance?.baselineId
      const index = roster.findIndex(entry => entry.baseline?.provenance?.baselineId === activeId)
      if (index === -1) throw new Error('CHARACTER_NOT_FOUND')
      roster[index] = { ...roster[index], baseline: nextBaseline }
      return { ...prev, baseline: nextBaseline, roster }
    })
    return snapshot(saved)
  }
  const selectSkill = async ({ groupIndex, baselineId } = {}, { signal } = {}) => {
    signal?.throwIfAborted()
    if (!Number.isInteger(groupIndex) || groupIndex < 1 || groupIndex > 256) throw new Error('INVALID_SKILL_GROUP')
    const currentState = await state.read()
    const previous = currentState.baseline
    if (!previous?.code) throw new Error('NO_BASELINE')
    const previousId = previous.provenance?.baselineId
    if (baselineId !== undefined && baselineId !== previousId) throw new Error('BASELINE_CHANGED')
    const skills = Array.isArray(previous.skills) ? previous.skills : null
    if (skills) {
      const selected = skills.find(item => item.index === groupIndex)
      if (!selected) throw new Error('SKILL_GROUP_NOT_FOUND')
      if (selected.main) return snapshot(currentState)
    }
    const activeEntry = (Array.isArray(currentState.roster) ? currentState.roster : [])
      .find(entry => entry?.baseline?.provenance?.baselineId === previousId)
    const previousCache = activeEntry?.skillCache && typeof activeEntry.skillCache === 'object' && !Array.isArray(activeEntry.skillCache)
      ? activeEntry.skillCache : {}
    const savedSkill = previousCache[String(groupIndex)]
    if (skills && validCachedSkill(savedSkill)) {
      const nextSkills = skills.map(item => ({ ...item, main: item.index === groupIndex }))
      const nextBaseline = makeBaseline({
        code: savedSkill.code,
        summary: savedSkill.summary,
        warnings: previous.warnings,
        correctionLayer: previous.correctionLayer || { mode: 'asImported' },
        provenance: { ...previous.provenance },
        skills: nextSkills,
      }, previous.provenance?.importedAt ?? clock(), previous.provenance?.characterSource || 'manual')
      const saved = await state.update((prev) => {
        signal?.throwIfAborted()
        if (prev.baseline?.provenance?.baselineId !== previousId) throw new Error('BASELINE_CHANGED')
        const roster = withActiveEntry(rosterOf(prev), prev)
        const activeId = prev.baseline?.provenance?.baselineId
        const index = roster.findIndex(entry => entry.baseline?.provenance?.baselineId === activeId)
        if (index === -1) throw new Error('CHARACTER_NOT_FOUND')
        const cache = roster[index].skillCache && validSkillCache(roster[index].skillCache) ? { ...roster[index].skillCache } : {}
        cache[String(groupIndex)] = { code: savedSkill.code, summary: structuredClone(savedSkill.summary) }
        roster[index] = { ...roster[index], baseline: nextBaseline, skillCache: cache }
        return { ...prev, baseline: nextBaseline, roster }
      })
      return snapshot(saved)
    }
    if (typeof runners.selectSkill !== 'function') throw new Error('SKILL_SWITCH_UNAVAILABLE')
    const result = await runners.selectSkill({ source: previous.code, groupIndex }, { signal })
    if (!result || typeof result.code !== 'string' || !result.code || !result.summary || !validSkillList(result.skills)) throw new Error('SKILL_SWITCH_FAILED')
    const nextBaseline = makeBaseline({
      ...result,
      warnings: previous.warnings,
      correctionLayer: previous.correctionLayer || { mode: 'asImported' },
      provenance: { ...previous.provenance },
      skills: result.skills,
    }, previous.provenance?.importedAt ?? clock(), previous.provenance?.characterSource || 'manual')
    const saved = await state.update((prev) => {
      signal?.throwIfAborted()
      if (prev.baseline?.provenance?.baselineId !== previousId) throw new Error('BASELINE_CHANGED')
      const roster = withActiveEntry(rosterOf(prev), prev)
      const activeId = prev.baseline?.provenance?.baselineId
      const index = roster.findIndex(entry => entry.baseline?.provenance?.baselineId === activeId)
      if (index === -1) throw new Error('CHARACTER_NOT_FOUND')
      const cache = roster[index].skillCache && validSkillCache(roster[index].skillCache) ? { ...roster[index].skillCache } : {}
      const currentGroup = skills?.find(item => item.main)?.index
      if (skills && Number.isInteger(currentGroup) && previous.summary && !cache[String(currentGroup)]) {
        cache[String(currentGroup)] = { code: previous.code, summary: previous.summary }
      }
      cache[String(groupIndex)] = { code: result.code, summary: result.summary }
      roster[index] = { ...roster[index], baseline: nextBaseline, skillCache: cache }
      return { ...prev, baseline: nextBaseline, roster }
    })
    return snapshot(saved)
  }
  const start = (action, input, options = {}) => {
    if (closed) throw new Error('COMPANION_UNLOADED')
    const source = options?.source === 'ai' ? 'ai' : 'sidebar'
    const boot = action === 'refreshLegacyCharacter' && input?.onlyIfEmpty === true
    if (boot && active.has(jobs.get(bootJobId)?.status)) return status(bootJobId)
    const work = action === 'refreshCharacter' ? refresh : action === 'refreshLegacyCharacter' ? refreshLegacy : action === 'applyQuestRewards' ? applyQuestRewards : action === 'switchCharacter' ? switchCharacter : action === 'renameCharacter' ? renameCharacter : action === 'acknowledgeWarnings' ? acknowledgeWarnings : action === 'listSkills' ? listSkills : action === 'selectSkill' ? selectSkill : (Object.hasOwn(actions, action) ? actions[action] : undefined)
    if (typeof work !== 'function') throw new Error('Unsupported companion operation')
    if ([...jobs.values()].filter((job) => active.has(job.status)).length >= 16) throw new Error('Companion queue is full')
    while (jobs.size >= 64) {
      const done = [...jobs.values()].find((job) => !active.has(job.status))
      if (!done) break
      jobs.delete(done.id)
      completion.delete(done.id)
    }
    const id = randomUUID()
    const job = { id, action, status: 'queued', queuedAt: clock(), cancelRequested: false, controller: new AbortController() }
    jobs.set(id, job)
    if (boot) bootJobId = id
    completion.set(id, serial(async () => {
      if (job.status === 'cancelled') return
      job.status = 'running'
      job.startedAt = clock()
      const signal = job.controller.signal
      try {
        const report = (phase, completed, max) => {
          if (job.status !== 'running' || !['searchMarket','simulateOutfits'].includes(phase) || !Number.isInteger(completed) || !Number.isInteger(max) || completed<0 || max<1 || completed>max) return
          job.progress = { phase, completed, max }
        }
        job.result = await work(input, { state, runners, signal, clock, report })
        if (job.result && sharedResultKey(action)) {
          try { recordSharedResult(await state.read(), action, job.result, { source }) } catch {}
        }
        if (DRAFT_ACTIONS.has(action)) {
          try { clearWorkspaceResults(await state.read(), DRAFT_RESULT_KEYS) } catch {}
        }
        job.status = 'completed'
      } catch (error) {
        job.status = signal.aborted && (error === signal.reason || error?.name === 'AbortError') ? 'cancelled' : 'failed'
        if (job.status === 'failed') {
          const message = error?.message || ''
          job.error = /^[A-Z0-9_ -]{3,80}(?: \(\d+\))?$/.test(message) ? message : (/^POE2-[A-Z0-9_-]{1,70}$/.test(error?.code || '') ? error.code : 'COMPANION_OPERATION_FAILED')
        }
      } finally { job.finishedAt = clock() }
    }))
    return status(id)
  }
  const cancel = (id) => {
    const job = jobs.get(id)
    if (!job) return null
    if (job.status === 'queued') {
      job.cancelRequested = true
      job.status = 'cancelled'
      job.finishedAt = clock()
    } else if (job.status === 'running') {
      job.cancelRequested = true
      job.status = 'cancelling'
      job.controller.abort()
    }
    return status(id)
  }
  return {
    getStatus: async () => {
      const saved = await state.read()
      ensureWorkspace(saved)
      return { ...snapshot(saved), workspace: workspaceSummary() }
    },
    getWorkspace,
    getWorkspaceRevision,
    syncWorkspace,
    updatePool,
    recordUpgradePlan,
    refreshCharacter: (input) => serial(() => refresh(input)),
    start, status, cancel, drain: () => tail,
    wait: (id) => completion.get(id)?.then(() => status(id)) || Promise.resolve(null),
    async close() { closed = true; for (const id of jobs.keys()) cancel(id); await tail },
  }
}
