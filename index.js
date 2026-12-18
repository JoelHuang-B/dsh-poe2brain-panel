import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { homedir, tmpdir } from 'node:os'
import { isAbsolute, join } from 'node:path'
import { createOperations, fileState } from './operations.js'
import { createPobRunner, execute, readCliJson, characterRunner, skillRunner, skillListRunner, legacyCharacterSource, legacyWorkbenchSource, createBrainSupportEditor } from './runtime.js'
import { createActions } from './actions.js'
import { slot } from './model.js'
import { createUpdater, createVersionChecker } from './updater.js'

export const inject = ['webServer']
export const API = '/poe2-panel/v1'
export const STATE_ROOT = 'dsh-poe2-panel'
const TOOL_NAME = 'poe2_panel_read'
const POOL_TOOL_NAME = 'poe2_panel_update_pool'
const PLAN_TOOL_NAME = 'poe2_panel_record_plan'
const PANEL_VERSION = '0.3.0-rc.14'
const LIMIT = 2 * 1024 * 1024 + 4096
const AI_TEXT_LIMIT = 4000
const AI_PAGE_DEFAULT = 6000
const AI_PAGE_MAX = 16000
const AI_ACTIONS = ['status', 'listDrafts', 'diagnose', 'spirit', 'lookup', 'rankRunes', 'rankSupports', 'rankDraft', 'compareBuilds', 'compareGear', 'planUpgrades', 'planCraft', 'checkVersions']
const AI_WORKSPACE_ACTIONS = ['workspace']
const UUID = /^[a-f\d]{8}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{4}-[a-f\d]{12}$/

function reply(res, code, payload) {
  res.statusCode = code
  res.setHeader('content-type', 'application/json; charset=utf-8')
  res.setHeader('cache-control', 'no-store')
  res.setHeader('x-content-type-options', 'nosniff')
  res.end(JSON.stringify(payload))
}

async function body(req) {
  if (!/^application\/json(?:;|$)/i.test(req.headers['content-type'] || '')) throw new Error('JSON_REQUIRED')
  if (Number(req.headers['content-length']) > LIMIT) throw new Error('PAYLOAD_TOO_LARGE')
  const chunks = []
  let bytes = 0
  for await (const chunk of req.iterator({ destroyOnReturn: false })) {
    bytes += chunk.length
    if (bytes > LIMIT) { req.resume(); throw new Error('PAYLOAD_TOO_LARGE') }
    chunks.push(chunk)
  }
  const data = JSON.parse(Buffer.concat(chunks).toString('utf8'))
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('INVALID_REQUEST')
  return data
}

const publicError = (error) => /^[A-Z0-9_ -]{3,80}(?: \(\d+\))?$/.test(error?.message || '') ? error.message : 'COMPANION_ERROR'
export function routeHandler({ operations, origin }) {
  return async (req, res, peer) => {
    if (peer?.principal?.kind !== 'owner') return reply(res, 403, { error: 'OWNER_REQUIRED' })
    if (req.method !== 'POST') return reply(res, 405, { error: 'POST_REQUIRED' })
    if (req.headers.origin !== origin() || (req.headers['sec-fetch-site'] && req.headers['sec-fetch-site'] !== 'same-origin') || req.headers['x-poe2-companion'] !== '1') return reply(res, 403, { error: 'ORIGIN_REQUIRED' })
    try {
      const input = await body(req)
      if (input.op === 'workspace') return reply(res, 200, { ok: true, result: await operations.getWorkspace() })
      if (input.op === 'workspace-revision') return reply(res, 200, { ok: true, result: await operations.getWorkspaceRevision() })
      if (input.op === 'syncWorkspace') {
        if (!input.data || typeof input.data !== 'object' || Array.isArray(input.data)) return reply(res, 400, { error: 'INVALID_OPERATION' })
        return reply(res, 200, { ok: true, result: await operations.syncWorkspace(input.data) })
      }
      if (input.op === 'status') return reply(res, 200, { ok: true, result: await operations.getStatus() })
      if (input.op === 'job' || input.op === 'cancel') {
        if (typeof input.id !== 'string' || !UUID.test(input.id)) return reply(res, 400, { error: 'INVALID_JOB' })
        const job = input.op === 'cancel' ? operations.cancel(input.id) : operations.status(input.id)
        return job ? reply(res, 200, { ok: true, job }) : reply(res, 404, { error: 'JOB_NOT_FOUND' })
      }
      if (input.op !== 'start' || typeof input.action !== 'string' || input.data != null && (typeof input.data !== 'object' || Array.isArray(input.data))) return reply(res, 400, { error: 'INVALID_OPERATION' })
      return reply(res, 202, { ok: true, job: operations.start(input.action, input.data || {}) })
    } catch (error) {
      return reply(res, error.message === 'PAYLOAD_TOO_LARGE' ? 413 : 400, { error: publicError(error) })
    }
  }
}

async function freePort() {
  const socket = createServer()
  await new Promise((resolve, reject) => { socket.once('error', reject); socket.listen(0, '127.0.0.1', resolve) })
  const port = socket.address().port
  await new Promise((resolve, reject) => socket.close(error => error ? reject(error) : resolve()))
  return port
}

const ERROR_HINTS = {
  BASELINE_CHANGED_OR_MISSING: '角色快照已变化或基线不匹配：先调用 { action: "status" } 读取当前 baselineId，再重试。',
  OFFER_NOT_FOUND: '没有找到这个 offerId：调用 workspace 查看候选池与可用结果，或重新 findGear。',
  OFFER_EXPIRED_OR_NOT_SIMULATABLE: '报价已过期（超过 20 分钟）或不可试穿：重新 findGear 获取新报价。',
  CANDIDATE_POOL_LIMIT_REACHED: '候选池上限 20 件：先移除部分候选或用 pruneExpired 清理过期项。',
  INVALID_WORKSPACE_UPDATE: 'updatePool 参数格式不正确：add/remove 必须是 offer id 字符串数组，clear/pruneExpired 必须是布尔值。',
  MARKET_SEARCH_REQUIRES_PANEL: 'AI 不能自动批量搜索市集：请用户在侧栏「提升」页发起整套预算搜索，或用 findGear 逐个部位查询。',
  MARKET_CHAT_SLOT_ONLY: '聊天 findGear 只支持单个装备部位（kind 省略或 "slot"），且不能带 query；名称/类型搜索请在侧栏进行。',
  MARKET_APPROVAL_REQUIRED: '本次国服市集查询未获一次性批准：请让用户重新确认，每次查询都需要单独批准。',
  UNSUPPORTED_AI_ACTION: '该动作不在当前 AI 工具中：修改候选池请使用 poe2_panel_update_pool；写操作与草稿修改必须由用户在侧栏完成。',
  WORKSPACE_REVISION_CONFLICT: '工作区版本冲突：重新读取 workspace 后重试。',
  DRAFT_REVISION_CONFLICT: '草稿已被修改：重新 listDrafts 获取最新 revision 后再试。',
  CRAFT_PLAN_EXPIRED_OR_INFEASIBLE: '做装方案已过期或不可行：重新 planCraft。',
  TOO_MANY_TARGETS: '目标数量超出上限：减少后重试。',
  INVALID_LOOKUP_KIND: 'lookup 需要 kind（ground/gem/unique/mod/base/rune/tree/companion/supports）与 query。',
  INVALID_ACTION_ARGUMENT: '参数格式不正确：请按对应工具的参数说明传入合法对象与字段（例如 metrics 需数字、actions 需 slot/name）；poe2_panel_record_plan 的数值必须来自整套试算。',
  RESULT_NOT_AVAILABLE: '没有这个共享结果：先调用 workspace 查看可用的 resultKey（以及 pool/crafts）。',
}
function hinted(error) {
  if (!error) return error
  const code = String(error.message ?? error)
  const hint = ERROR_HINTS[code]
  if (!hint) return error instanceof Error ? error : new Error(code)
  const wrapped = new Error(code + ' · 提示：' + hint)
  wrapped.cause = error
  return wrapped
}

export function workspaceDigest(view, data = {}) {
  if (!view || typeof view !== 'object') throw new Error('INVALID_ACTION_ARGUMENT')
  const offset = data.offset === undefined ? 0 : data.offset
  const pageSize = data.limit === undefined ? AI_PAGE_DEFAULT : data.limit
  if (!Number.isInteger(offset) || offset < 0 || !Number.isInteger(pageSize) || pageSize < 1 || pageSize > AI_PAGE_MAX) throw new Error('INVALID_ACTION_ARGUMENT')
  const resultKey = data.resultKey
  if (resultKey !== undefined && resultKey !== null && resultKey !== '') {
    if (typeof resultKey !== 'string') throw new Error('INVALID_ACTION_ARGUMENT')
    let value
    if (resultKey === 'pool') value = view.pool
    else if (resultKey === 'crafts') value = view.crafts
    else {
      const results = view.results && typeof view.results === 'object' ? view.results : {}
      if (!Object.prototype.hasOwnProperty.call(results, resultKey)) throw new Error('RESULT_NOT_AVAILABLE')
      value = results[resultKey]
    }
    if (value == null) throw new Error('RESULT_NOT_AVAILABLE')
    const text = JSON.stringify(value)
    const pageEnd = Math.min(text.length, offset + pageSize)
    if (offset > text.length) throw new Error('INVALID_ACTION_ARGUMENT')
    const truncated = pageEnd < text.length
    return { resultKey, revision: view.revision, baselineId: view.baselineId, offset, limit: pageSize, chars: text.length, truncated, ...(truncated ? { nextOffset: pageEnd } : {}), text: text.slice(offset, pageEnd) }
  }
  const pool = (Array.isArray(view.pool) ? view.pool : []).map(item => ({
    id: item?.id ?? null, name: item?.name ?? null, equipmentSlot: item?.equipmentSlot ?? null,
    price: item?.price ?? null, tryable: item?.tryable === true, expired: item?.expired === true,
  }))
  const crafts = (Array.isArray(view.crafts) ? view.crafts : []).map(item => ({
    planId: item?.planId ?? null, equipmentSlot: item?.equipmentSlot ?? null, name: item?.name ?? null,
    itemChars: typeof item?.item === 'string' ? item.item.length : 0,
  }))
  const results = {}
  for (const [key, value] of Object.entries(view.results && typeof view.results === 'object' ? view.results : {})) {
    if (value == null) continue
    const text = JSON.stringify(value)
    results[key] = {
      status: value?.status ?? null, warnings: Array.isArray(value?.warnings) ? value.warnings.slice(0, 8) : [],
      provenance: value?.provenance ?? null, chars: text.length,
      preview: text.length > 280 ? text.slice(0, 280) + '…' : text,
    }
  }
  return { revision: view.revision, baselineId: view.baselineId, pool, crafts, results }
}

export function statusDigest(status) {
  if (!status || typeof status !== 'object') return status
  const { data, skills, questRewards, ...rest } = status
  const card = data?.card && typeof data.card === 'object' ? data.card : null
  const alerts = Array.isArray(card?.alerts) ? card.alerts : []
  const trimmed = card ? {
    card: {
      build: card.build ?? null, values: card.values ?? null, selectedSkill: card.selectedSkill ?? null,
      alerts: alerts.slice(0, 8), alertCount: alerts.length,
    },
  } : data ?? null
  return {
    ...rest,
    data: trimmed,
    skillCount: Array.isArray(skills) ? skills.length : 0,
    questRewardCount: questRewards && typeof questRewards === 'object' ? Object.keys(questRewards).length : 0,
  }
}

const DATA_GUIDE = [
  'data 为对象，按 action 传参（省略可选字段用默认值）；结果通过共享工作区只读汇总，工具不修改角色或草稿：',
  'status: {} 角色快照摘要、能力与工作区摘要。',
  'listDrafts: {} 列出草稿（id/revision/name/stale 等）。',
  'workspace: {} 读取工作区摘要（pool、crafts 概览、共享结果摘要与字符数）；{ resultKey, offset?, limit? } 以 JSON 文本分页读取单个完整结果。resultKey 可为 ' + ['findGear','compareGear','planUpgrades','planCraft','compareBuilds','rankDraft','rankRunes','rankSupports','lookup','diagnose','spirit'] + '，以及特殊键 "pool"、"crafts"。offset 为非负整数，limit 默认 ' + AI_PAGE_DEFAULT + '、范围 1..' + AI_PAGE_MAX + '；返回 nextOffset 时继续传它读取下一页。',
  'diagnose / spirit: { baselineId }。',
  'lookup: { kind: "ground"|"gem"|"unique"|"mod"|"base"|"rune"|"tree"|"companion"|"supports", query: string }。',
  'rankRunes: { baselineId, equipmentSlot?: 部位, metric?: "CombinedDPS"|"TotalEHP"|"Spirit" }。',
  'rankSupports: { baselineId, group: 1..100 技能组编号 }。',
  'rankDraft: { baselineId? , draftId?, revision?, kind?: "plan"|"rank-wheels"|"steiner", points?: 默认 10, nodes?: 最多 12 个天赋名或节点 ID }；传 draftId 时必须同时传 revision；steiner 需要 nodes。',
  'compareBuilds: { draftId, revision, scenario?: 默认为 "map" }。',
  'compareGear: { baselineId, offerIds?: 最多 3 个 offerId, equipmentSlot?, item?, scenario?: 默认为 "map" }；offerIds 与粘贴 item 二选一。',
  'planUpgrades: { baselineId, totalBudget: 如 "10D" 或 { amount, currency }, offerIds?: offerId 数组, crafts?: [{ planId, equipmentSlot, name, item, reserve? }], scenario?, exPerDiv?, exPerChaos?, resistanceFloor?: 0..90 }；autoSearch 必须为 false 或省略，AI 不能批量搜市集。',
  'planCraft: { mode: "guided"|"endgame", base?, item?, ilvl?: 1..100（默认 82）, wants?: 每行一个必选目标（最多 6）, alternatives?: 每行一个备选组（最多 4）, budget? }。',
  'checkVersions: {} 检查各来源版本（可能联网）。',
  '所有需要角色数据的动作都要传当前 baselineId（可先 status 获取）；基线变化会返回 BASELINE_CHANGED_OR_MISSING。',
].join('\n')

function renderValue(value) {
  if (typeof value === 'string') return value
  if (value && typeof value === 'object' && typeof value.resultKey === 'string' && typeof value.text === 'string' && Number.isInteger(value.offset)) {
    const total = Number.isInteger(value.chars) ? value.chars : (value.text.length + value.offset)
    const pagination = value.truncated && value.nextOffset != null ? '；下一页传 offset=' + value.nextOffset : '；已到末尾'
    return '共享结果 ' + value.resultKey + '（revision ' + value.revision + '，offset ' + value.offset + '，共 ' + total + ' 字符' + pagination + '）\n' + value.text
  }
  const text = JSON.stringify(value)
  if (text.length <= AI_TEXT_LIMIT) return text
  return text.slice(0, AI_TEXT_LIMIT) + '\n…[输出已截断：完整 JSON 共 ' + text.length + ' 字符。共享结果可调用 workspace 并指定 resultKey 分页读取，例如 {"action":"workspace","data":{"resultKey":"findGear","offset":0,"limit":6000}}。]'
}

export function deferredTool(operations, { approval, allowCnTrade = false, name = TOOL_NAME } = {}) {
  const canAsk = allowCnTrade === true && typeof approval?.request === 'function'
  const available = [...AI_ACTIONS, ...AI_WORKSPACE_ACTIONS, ...(canAsk ? ['findGear'] : [])]
  const description = 'Read-only PoE2 analysis using the same character snapshot and validators as the sidebar. Actions: ' + available.join(', ') + '. Results from shared actions are recorded into the sidebar workspace; use workspace for a compact overview (pool, crafts, result summaries, char counts) and workspace with { resultKey, offset, limit } to page through one full result. To change the shared candidate pool, call the separate tool poe2_panel_update_pool (this tool cannot). Changing the shared pool never buys items or modifies the character. Never changes drafts, character data, or settings.' + (canAsk ? ' CN findGear is limited to one equipmentSlot (kind=slot, omit query) and needs one-time host approval for every call. Use the sidebar for name/type searches. Never reuse approval or pass in a credential.' : '')
  return {
    name, deferLoading: true, description,
    parameters: {
      type: 'object',
      properties: {
        action: { type: 'string', enum: available, description: '要执行的只读动作；具体入参见 data 的说明。' },
        data: { type: 'object', description: DATA_GUIDE },
      },
      required: ['action'], additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: renderValue(value) }] },
    timeoutMs: 180000,
    async execute({ action, data = {} }, { signal, agent, callId } = {}) {
      try {
        if (!available.includes(action)) throw new Error('UNSUPPORTED_AI_ACTION')
        if (data !== undefined && (data === null || typeof data !== 'object' || Array.isArray(data))) throw new Error('INVALID_ACTION_ARGUMENT')
        const input = data ?? {}
        if (action === 'planUpgrades' && input.autoSearch === true) throw new Error('MARKET_SEARCH_REQUIRES_PANEL')
        signal?.throwIfAborted?.()
        if (action === 'workspace') return workspaceDigest(await operations.getWorkspace(), input)
        if (action === 'status') return statusDigest(await operations.getStatus())
        if (action === 'findGear') {
          if (!agent || typeof callId !== 'string' || !callId) throw new Error('MARKET_APPROVAL_REQUIRED')
          const { baselineId, equipmentSlot, kind, query, budget, mustHave, prefer } = input
          if ((kind !== undefined && kind !== 'slot') || (query != null && query !== '')) throw new Error('MARKET_CHAT_SLOT_ONLY')
          const approvedSlot = slot(equipmentSlot)
          const status = await operations.getStatus()
          if (!baselineId || baselineId !== status.provenance?.baselineId) throw new Error('BASELINE_CHANGED_OR_MISSING')
          const decision = await Promise.resolve().then(() => approval.request({ agent, callId, toolName: name, reason: '只读查询国服可担保装备（' + approvedSlot + '），使用本机已配置登录态；不购买、私聊、修改角色或凭据。', signal })).catch(() => null)
          signal?.throwIfAborted?.()
          if (decision !== 'allowed-once') throw new Error('MARKET_APPROVAL_REQUIRED')
          return await runJob(operations, 'findGear', { baselineId, equipmentSlot: approvedSlot, kind: 'slot', budget, mustHave, prefer }, signal)
        }
        return await runJob(operations, action, input, signal)
      } catch (error) {
        throw hinted(error)
      }
    },
  }
}

async function runJob(operations, action, data, signal) {
  const job = operations.start(action, data, { source: 'ai' })
  const cancel = () => operations.cancel(job.id)
  signal?.addEventListener?.('abort', cancel, { once: true })
  try {
    const ended = await operations.wait(job.id)
    signal?.throwIfAborted?.()
    if (ended.status !== 'completed') throw Object.assign(new Error(ended.error || 'WORK_NOT_COMPLETED'), { jobStatus: ended.status })
    return JSON.parse(JSON.stringify(ended.result))
  } finally { signal?.removeEventListener?.('abort', cancel) }
}

export function poolTool(operations, { name = POOL_TOOL_NAME } = {}) {
  return {
    name, deferLoading: true,
    description: 'Modify the shared sidebar candidate pool (preselected offers) for the current PoE2 character baseline. add/remove accept offer ids from AI findGear results or workspace responses; offers expire 20 minutes after they were queried. Results are compact acknowledgements { baselineId, revision, pool, crafts, merged }. This tool never buys items, simulates gear, modifies the character, or edits drafts; only use it on an explicit PoE2 request from the user.',
    parameters: {
      type: 'object',
      properties: {
        baselineId: { type: 'string', description: '当前角色基线 ID；先调用 poe2_panel_read status 获取，基线变化会被拒绝。' },
        add: { type: 'array', items: { type: 'string' }, description: '要纳入候选池的 offer id（不能超过候选池上限 20）。过期报价会被拒绝。' },
        remove: { type: 'array', items: { type: 'string' }, description: '要移出候选池的 offer id。' },
        clear: { type: 'boolean', description: 'true 时先清空候选池，再应用 add。' },
        pruneExpired: { type: 'boolean', description: 'true 时同时移除已超过 20 分钟有效期的候选。' },
      },
      required: ['baselineId'], additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: renderValue(value) }] },
    timeoutMs: 30000,
    async execute(args = {}, { signal } = {}) {
      try {
        signal?.throwIfAborted?.()
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('INVALID_WORKSPACE_UPDATE')
        const { baselineId, add, remove, clear, pruneExpired } = args
        if (typeof baselineId !== 'string' || !baselineId) throw new Error('BASELINE_CHANGED_OR_MISSING')
        if ((add !== undefined && !Array.isArray(add)) || (remove !== undefined && !Array.isArray(remove)) || (clear !== undefined && typeof clear !== 'boolean') || (pruneExpired !== undefined && typeof pruneExpired !== 'boolean')) throw new Error('INVALID_WORKSPACE_UPDATE')
        return await operations.updatePool({ baselineId, add, remove, clear, pruneExpired })
      } catch (error) {
        throw hinted(error)
      }
    },
  }
}

export function planTool(operations, { name = PLAN_TOOL_NAME } = {}) {
  const metricNames = 'dps, ehp, life, es, spirit, spiritTotal, physicalHit, fireHit, coldHit, lightningHit, chaosHit, fire, cold, lightning, chaos, str, dex, int'
  const slots = ['Weapon 1', 'Weapon 2', 'Helmet', 'Body Armour', 'Gloves', 'Boots', 'Amulet', 'Ring 1', 'Ring 2', 'Belt']
  return {
    name, deferLoading: true,
    description: 'Record an AI-verified upgrade plan (outfit budget tiers) for the current PoE2 character so it appears in the sidebar budget view (整套预算方案) and its gains preview in the character header. Use this only after simulating each whole outfit with the engine (for example pob2 what-if on the complete set); do not record per-item sums or guesses. Each tier carries known cost, gear actions, and before/after metrics. The recommended tier is marked and drives the header preview. Writes only results.planUpgrades of the in-memory shared workspace for the same baseline. This tool never buys items, applies gear or tree changes, edits the character, drafts, or candidate pool.',
    parameters: {
      type: 'object',
      properties: {
        baselineId: { type: 'string', description: '当前角色基线 ID；先调用 poe2_panel_read status 获取，基线变化会被拒绝。' },
        scenario: { type: 'string', enum: ['map', 'boss'], description: '试算场景；侧栏只显示与当前筛选场景一致的结果。默认 map。' },
        title: { type: 'string', description: '方案标题（≤120 字）。' },
        summary: { type: 'string', description: '一句话结论（≤800 字）。' },
        method: { type: 'string', description: '取证与试算方法（≤200 字），如「pob2 0.2.18 what-if 整套换装+天赋，只读未应用」。' },
        notes: { type: 'array', items: { type: 'string' }, description: '方案级注意事项（≤10 条，每条 ≤600 字）：前提、模拟口径、未验证项、价格区服与日期。' },
        league: { type: 'string', description: '价格所属赛季/区服（≤80 字）；缺省沿用角色快照的 league。' },
        currency: { type: 'string', description: '成本单位（缺省 exalted）；侧栏按此显示成本。' },
        baseMetrics: { type: 'object', description: '当前角色的 before 指标（数字）：' + metricNames + '。未在单档 metrics 对象里写 before 时使用这里的同名值。' },
        plans: {
          type: 'array', description: '1..6 档方案，建议按花费从低到高；每档至少 1 个换装/制作动作。',
          items: {
            type: 'object',
            properties: {
              id: { type: 'string', description: '可选唯一 id；缺省 tier-1、tier-2…' },
              label: { type: 'string', description: '这一档的短标题（≤80 字），例如「首选 · 51 ex」。' },
              recommended: { type: 'boolean', description: '是否首选（最多一档生效；都不标时选第一档）。' },
              knownCost: { type: 'number', description: '已知装备成本合计（按 currency 计，非负）。' },
              actions: {
                type: 'array',
                items: {
                  type: 'object',
                  properties: {
                    slot: { type: 'string', enum: slots, description: '部位英文 id：' + slots.join(' / ') },
                    name: { type: 'string', description: '装备名（≤120 字）。' },
                    kind: { type: 'string', enum: ['buy', 'craft'], description: '缺省 buy。' },
                    replaces: { type: 'string', description: '替换掉的现有装备名（可选）。' },
                    why: { type: 'string', description: '为什么换它 / 关键属性（≤400 字，可选）。' },
                    price: { type: 'object', properties: { amount: { type: 'number' }, currency: { type: 'string' } }, required: ['amount', 'currency'], description: '该件报价（可选）。' },
                    marketLink: { type: 'object', properties: { url: { type: 'string' }, kind: { type: 'string', enum: ['search', 'listing'] } }, description: '国服市集链接（可选；仅允许 poe.game.qq.com 或 pathofexile.com 域名）。' },
                  },
                  required: ['slot', 'name'],
                },
              },
              metrics: { type: 'object', description: '本档试算后的 after 指标：键同 baseMetrics；数字表示 after（before 取 baseMetrics），或 {before?, after} 对象。至少一项。每个指标都会计算 delta 与 percent。' },
              notes: { type: 'array', items: { type: 'string' }, description: '该档补充说明（≤8 条，每条 ≤600 字）。' },
            },
            required: ['label', 'actions', 'metrics'],
          },
        },
      },
      required: ['baselineId', 'plans'], additionalProperties: false,
    },
    output: { schema: { type: 'object' }, render: (_args, value) => [{ type: 'text', text: renderValue(value) }] },
    timeoutMs: 30000,
    async execute(args = {}, { signal } = {}) {
      try {
        signal?.throwIfAborted?.()
        if (!args || typeof args !== 'object' || Array.isArray(args)) throw new Error('INVALID_ACTION_ARGUMENT')
        if (typeof args.baselineId !== 'string' || !args.baselineId) throw new Error('BASELINE_CHANGED_OR_MISSING')
        return await operations.recordUpgradePlan(args)
      } catch (error) {
        throw hinted(error)
      }
    },
  }
}

export async function apply(ctx, config = {}) {
  const localApp = process.env.LOCALAPPDATA || join(homedir(), '.local', 'share')
  const liveRuntime = join(localApp, 'pob4agents2')
  const engineDir = config.engineDir || join(liveRuntime, 'engine')
  const stateDir = join(localApp, STATE_ROOT)
  const pobBin = config.pobBin || process.env.POE2_COMPANION_POB_BIN
  const brainBin = config.brainBin || process.env.POE2_COMPANION_BRAIN_BIN
  const state = fileState(stateDir)
  let runtimeDir
  let pob
  if (typeof pobBin === 'string' && isAbsolute(pobBin)) {
    runtimeDir = await mkdtemp(join(tmpdir(), 'dsh-poe2-companion-'))
    try {
      pob = createPobRunner({ binary: pobBin, runtimeDir, engineDir, port: await freePort(), requireTradeCookie:true, getTradeCookie: async () => {
        if (config.allowCnTrade !== true) return undefined
        if (process.platform !== 'win32') return process.env.POB2_CN_POESESSID
        const response = await execute(join(process.env.SystemRoot || 'C:/Windows', 'System32', 'reg.exe'), ['query', 'HKCU\\Environment', '/v', 'POB2_CN_POESESSID'], { timeoutMs: 2000 })
        return response.ok ? /^\s*POB2_CN_POESESSID[ \t]+REG_SZ[ \t]+([^\r\n]+)$/im.exec(response.stdout)?.[1].trim() : undefined
      } })
      await pob.validateIsolation(liveRuntime)
    } catch (error) { await rm(runtimeDir, { recursive: true, force: true }); throw error }
  }
  const brainEnv = () => {
    const env = Object.fromEntries(Object.entries(process.env).filter(([k]) => !/^(POB2_|POE2BRAIN_|POE2_.*(?:COOKIE|SESSID)|POESESSID$)/i.test(k)))
    return { ...env, POE2BRAIN_CACHE_DIR: join(stateDir, 'brain'), POE2BRAIN_NO_UPDATE_CHECK: '1', POE2BRAIN_NO_AUTO_UPDATE: '1', POE2BRAIN_LOG: '0' }
  }
  const brain = typeof brainBin === 'string' && isAbsolute(brainBin) ? async (args, opts = {}) => {
    const response = await execute(brainBin, [...args, '--json'], { ...opts, env: brainEnv() })
    opts.signal?.throwIfAborted()
    const data = readCliJson(response.stdout)
    if (!response.ok || !data) throw new Error('POE2BRAIN_UNAVAILABLE')
    return data
  } : undefined
  const brainUpdate = typeof brainBin === 'string' && isAbsolute(brainBin) ? async (opts = {}) => {
    const args = ['update', '--json']
    if (opts.cn === true) args.push('--cn')
    const response = await execute(brainBin, args, { signal: opts.signal, timeoutMs: 900000, env: brainEnv() })
    opts.signal?.throwIfAborted()
    return { response, data: readCliJson(response.stdout) }
  } : undefined
  const supportEditor = createBrainSupportEditor({ binary:brainBin, engineSeed:config.brainSupportEngineDir, runtimeDir })
  const legacyWorkbench = legacyWorkbenchSource(config.legacyWorkbenchFile)
  const confirmedCorrections = Boolean(config.questCorrections && Object.keys(config.questCorrections).length && /^[a-f0-9]{64}$/.test(config.questCorrectionsSourceSha256 || ''))
  const runner = pob || new Proxy({}, { get: () => async () => { throw new Error('CANDIDATE_CLI_NOT_CONFIGURED') } })
  const checkVersions = createVersionChecker({ pob: runner, brain, installed: PANEL_VERSION })
  const updater = createUpdater({ pob: runner, brainUpdate, checkVersions, pobBin: typeof pobBin === 'string' && isAbsolute(pobBin) ? pobBin : undefined, stateDir })
  const operations = createOperations({ state, capabilities:{ supportEdit:Boolean(supportEditor), legacyDraft:Boolean(legacyWorkbench), confirmedCorrections }, runners: {
    refresh: characterRunner(runner, { corrections: config.questCorrections || {}, correctionSourceId:config.questCorrectionsSourceSha256, requireCorrectionSource:true, league: config.league, verifyRuntime: () => runner.validateIsolation(liveRuntime) }),
    listSkills: skillListRunner(runner, { verifyRuntime: () => runner.validateIsolation(liveRuntime) }),
    selectSkill: skillRunner(runner, { verifyRuntime: () => runner.validateIsolation(liveRuntime) }),
    legacySource: legacyCharacterSource(config.legacyCharacterFile),
    retainLegacySource: config.retainLegacyCharacterSource === true,
    legacyCorrections:confirmedCorrections,
  }, actions: createActions({ pob: runner, brain, supportEditor, legacyWorkbench, checkVersions, applyUpdates: updater.applyUpdates }) })
  const handler = routeHandler({ operations, origin: () => ctx.webServer.getOrigin() })
  const dispose = ctx.webServer.register({ kind: 'exact', path: API, auth: 'required', handler })
  ctx.effect(() => () => {
    dispose()
    void operations.close().then(async () => {
      if (!runtimeDir) return
      const stopped = await pob.run(['stop'], { timeoutMs: 5000 }).then(() => true, () => false)
      if (stopped) await rm(runtimeDir, { recursive: true, force: true })
    }).catch(() => {})
  })
  if (config.enableAiTool === true) {
    const tools = ctx.get('tools')
    if (tools) {
      const approval = ctx.get('approval')
      ctx.effect(() => tools.register(deferredTool(operations, { approval, allowCnTrade: config.allowCnTrade === true })))
      ctx.effect(() => tools.register(poolTool(operations)))
      ctx.effect(() => tools.register(planTool(operations)))
    }
  }
}
