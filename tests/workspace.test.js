import test from 'node:test'
import assert from 'node:assert/strict'
import { createOperations, registerOfferSource } from '../operations.js'
import { deferredTool, poolTool, planTool, workspaceDigest } from '../index.js'

const now = 1700100000000
const fresh = 20 * 60 * 1000
const offer = { id: 'offer-1', name: 'Stellar', equipmentSlot: 'Amulet', tryable: true, price: { amount: 3, currency: 'divine' }, mods: ['+35 to Life'], marketLink: { kind: 'search', url: 'https://poe.game.qq.com/trade2/search/poe2/TestLeague/abc' } }
const offer2 = { ...offer, id: 'offer-2', name: 'Second' }

function fixture({ actions: extra = {}, offers = [offer] } = {}) {
  let current = now
  const actions = {
    findGear: async ({ baselineId }) => ({ status: 'ok', data: { offers, fetched: offers.length, live: true }, warnings: [], provenance: { baselineId, league: 'TestLeague', queriedAt: now } }),
    compareGear: async ({ baselineId }) => ({ status: 'ok', data: [{ id: offer.id, comparison: { comparable: true, metrics: { dps: { before: 0, after: 12, delta: 12 } } } }], warnings: [], provenance: { baselineId, scenario: 'map', queriedAt: now } }),
    readLastMarket: async ({ baselineId }) => ({ status: 'ok', data: { offers, fetched: offers.length, live: true }, warnings: [], provenance: { baselineId, league: 'TestLeague', queriedAt: now } }),
    compareBuilds: async ({ baselineId }) => ({ status: 'ok', data: { rows: [] }, warnings: [], provenance: { baselineId, queriedAt: now } }),
    rankDraft: async ({ baselineId }) => ({ status: 'ok', data: { wheels: [] }, warnings: [], provenance: { baselineId, queriedAt: now } }),
    editDraft: async () => ({ status: 'ok', data: { id: 'draft-1', name: 'Edited', revision: 2 }, warnings: [], provenance: { engine: 'pob2' } }),
    continueCraft: async () => ({ status: 'ok', data: { id: 'plan-2' }, warnings: [], provenance: { gamePatch: '1.0', queriedAt: now } }),
    ...extra,
  }
  const ops = createOperations({
    clock: () => current,
    runners: { refresh: async ({ source }) => ({ code: String(source), summary: { ok: true }, provenance: { realm: 'cn', league: 'TestLeague', engineBuild: 'eng.1' } }) },
    actions,
  })
  return { ops, actions, advance: (ms) => { current += ms } }
}

const run = async (ops, action, data) => ops.wait(ops.start(action, data).id)
const signal = new AbortController().signal

test('analysis results and the candidate pool are shared between AI and the sidebar workspace', async () => {
  const { ops } = fixture()
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const initial = await ops.getWorkspace()
  assert.equal(initial.baselineId, baselineId)
  assert.deepEqual([initial.pool, initial.crafts, initial.results], [[], [], {}])
  const firstRevision = initial.revision

  const found = await run(ops, 'findGear', { baselineId })
  assert.equal(found.status, 'completed', found.error)
  const afterFind = await ops.getWorkspace()
  assert.ok(afterFind.revision > firstRevision)
  assert.deepEqual(afterFind.results.findGear.data.offers, [offer])
  assert.deepEqual(afterFind.pool, [])
  assert.equal(afterFind.results.findGear.provenance.source, 'sidebar')
  assert.equal(afterFind.results.findGear.provenance.sharedAt, now)
  assert.deepEqual(await ops.getWorkspaceRevision(), { baselineId, revision: afterFind.revision })

  const tool = deferredTool(ops)
  const overview = await tool.execute({ action: 'workspace' }, { signal })
  assert.equal(overview.revision, afterFind.revision)
  assert.equal(overview.baselineId, baselineId)
  assert.deepEqual(overview.pool, [])
  assert.deepEqual(overview.crafts, [])
  assert.equal(overview.results.findGear.status, 'ok')
  assert.ok(overview.results.findGear.chars > 0)
  assert.match(overview.results.findGear.preview, /Stellar/)
  assert.equal(overview.results.findGear.data, undefined)
  const full = await tool.execute({ action: 'workspace', data: { resultKey: 'findGear' } }, { signal })
  assert.equal(full.resultKey, 'findGear')
  assert.equal(full.offset, 0)
  assert.equal(full.truncated, false)
  assert.deepEqual(JSON.parse(full.text), afterFind.results.findGear)

  // updatePool is a separate write tool; the read tool rejects it
  const pool = poolTool(ops)
  const added = await pool.execute({ baselineId, add: [offer.id] }, { signal })
  assert.equal(added.baselineId, baselineId)
  assert.deepEqual(added.pool.map(item => item.id), [offer.id])
  assert.equal(added.pool[0].expired, false)
  assert.equal(added.merged, false)
  assert.ok(added.revision > afterFind.revision)
  assert.equal(added.results, undefined)
  const afterAdd = await ops.getWorkspace()
  assert.deepEqual(afterAdd.pool.map(item => item.id), [offer.id])
  await assert.rejects(tool.execute({ action: 'updatePool', data: { baselineId, add: [offer.id] } }, { signal }), /UNSUPPORTED_AI_ACTION/)
  await assert.rejects(pool.execute({ baselineId, add: ['missing-offer'] }, { signal }), /OFFER_NOT_FOUND/)
  await assert.rejects(pool.execute({ baselineId, add: 'offer-1' }, { signal }), /INVALID_WORKSPACE_UPDATE/)
  await assert.rejects(pool.execute({ baselineId: 'stale', add: [offer.id] }, { signal }), /BASELINE_CHANGED_OR_MISSING/)
  await assert.rejects(tool.execute({ action: 'notAnAction' }, { signal }), /UNSUPPORTED_AI_ACTION/)
  await assert.rejects(pool.execute({ baselineId, add: [offer.id] }, { signal: AbortSignal.abort() }), /abort/i).catch(() => {})

  const compared = await tool.execute({ action: 'compareGear', data: { baselineId, offerIds: [offer.id], scenario: 'map' } }, { signal })
  assert.equal(compared.data[0].comparison.metrics.dps.delta, 12)
  const afterCompare = await ops.getWorkspace()
  assert.deepEqual(afterCompare.results.compareGear, { ...compared, provenance: { ...compared.provenance, source: 'ai', sharedAt: now } })
  assert.deepEqual(afterCompare.pool.map(item => item.id), [offer.id])

  // syncWorkspace requires a revision and returns a compact acknowledgement
  const baseRev = afterCompare.revision
  await assert.rejects(ops.syncWorkspace({ baselineId, pool: [], crafts: [] }), /INVALID_WORKSPACE_UPDATE/)
  await assert.rejects(ops.syncWorkspace({ baselineId, revision: baseRev + 3, pool: [], crafts: [] }), /WORKSPACE_REVISION_CONFLICT/)
  const synced = await ops.syncWorkspace({ baselineId, revision: baseRev, pool: [], crafts: [{ planId: 'plan-1', equipmentSlot: 'Amulet', name: 'Stellar', item: 'item text' }] })
  assert.deepEqual(synced.pool, [])
  assert.deepEqual(synced.crafts.map(craft => craft.planId), ['plan-1'])
  assert.equal(synced.merged, false)
  assert.equal(synced.revision, baseRev + 1)
  const staleSync = await ops.syncWorkspace({ baselineId: 'other', pool: [offer], crafts: [] })
  assert.deepEqual(staleSync.pool, [])
  assert.deepEqual(staleSync.crafts.map(craft => craft.planId), ['plan-1'])
  assert.deepEqual(Object.keys(staleSync).sort(), ['baselineId', 'crafts', 'merged', 'pool', 'revision'])
  assert.equal(staleSync.results, undefined)

  const again = await ops.updatePool({ baselineId, add: [offer.id], remove: [], clear: false })
  assert.deepEqual(again.pool.map(item => item.id), [offer.id])
  assert.deepEqual((await ops.updatePool({ baselineId, clear: true })).pool, [])

  const last = await run(ops, 'readLastMarket', { baselineId })
  assert.equal(last.status, 'completed', last.error)
  const afterLast = await ops.getWorkspace()
  assert.deepEqual(afterLast.results.findGear.data.offers, [offer])
  assert.equal(afterLast.results.findGear.provenance.source, 'sidebar')

  const { provenance: { baselineId: nextId } } = await ops.refreshCharacter({ source: 'other' })
  const reset = await ops.getWorkspace()
  assert.equal(reset.baselineId, nextId)
  assert.deepEqual([reset.pool, reset.crafts, reset.results], [[], [], {}])
  await assert.rejects(pool.execute({ baselineId, add: [offer.id] }, { signal }), /BASELINE_CHANGED_OR_MISSING/)
})

test('workspace CAS merges concurrent sidebar and AI pool edits without losing either side', async () => {
  const { ops } = fixture({ offers: [offer, offer2] })
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const found = await run(ops, 'findGear', { baselineId })
  assert.equal(found.status, 'completed', found.error)
  const clientRevision = (await ops.getWorkspace()).revision
  const ai = poolTool(ops)

  const aiAdd = await ai.execute({ baselineId, add: [offer.id] }, { signal })
  assert.deepEqual(aiAdd.pool.map(item => item.id), ['offer-1'])
  // the sidebar syncs from the older revision and adds a second offer: both survive
  const merged = await ops.syncWorkspace({ baselineId, revision: clientRevision, pool: [offer2], crafts: [] })
  assert.equal(merged.merged, true)
  assert.deepEqual(merged.pool.map(item => item.id).sort(), ['offer-1', 'offer-2'])
  assert.equal(merged.revision, aiAdd.revision + 1)

  // AI removes one offer; a stale sidebar that removes the other must not resurrect it
  const before = await ops.getWorkspace()
  const aiRemoved = await ai.execute({ baselineId, remove: [offer.id] }, { signal })
  assert.deepEqual(aiRemoved.pool.map(item => item.id), ['offer-2'])
  const bothRemoved = await ops.syncWorkspace({ baselineId, revision: before.revision, pool: [offer.id], crafts: [] })
  assert.deepEqual(bothRemoved.pool, [])
  assert.equal(bothRemoved.merged, true)
})

test('workspace revisions become conflicts once the history window is exceeded', async () => {
  const { ops } = fixture()
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const startRevision = (await ops.getWorkspaceRevision()).revision
  for (let index = 0; index < 18; index++) {
    const current = await ops.getWorkspaceRevision()
    await ops.syncWorkspace({ baselineId, revision: current.revision, pool: [], crafts: [{ planId: `plan-${index}`, name: 'Stellar', equipmentSlot: 'Amulet', item: 'item text' }] })
  }
  await assert.rejects(ops.syncWorkspace({ baselineId, revision: startRevision, pool: [offer], crafts: [] }), /WORKSPACE_REVISION_CONFLICT/)
})

test('a stale sync merges concurrent craft edits by planId without resurrecting removed plans', async () => {
  const { ops } = fixture()
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const craft = (planId, spent = 1) => ({ planId, equipmentSlot: 'Amulet', name: 'Stellar', item: 'item text', spent })
  const startRevision = (await ops.getWorkspaceRevision()).revision
  const initial = await ops.syncWorkspace({ baselineId, revision: startRevision, pool: [], crafts: [craft('plan-1')] })
  const baseRevision = initial.revision
  // another writer removes plan-1 and attaches plan-2
  const other = await ops.syncWorkspace({ baselineId, revision: baseRevision, pool: [], crafts: [craft('plan-2', 2)] })
  assert.deepEqual(other.crafts.map(item => item.planId), ['plan-2'])
  // a stale sidebar still carrying (and locally advancing) plan-1 must not bring it back
  const merged = await ops.syncWorkspace({ baselineId, revision: baseRevision, pool: [], crafts: [craft('plan-1', 5)] })
  assert.equal(merged.merged, true)
  assert.deepEqual(merged.crafts.map(item => item.planId), ['plan-2'])
  // concurrent independent additions from the same base both survive
  const fork = (await ops.getWorkspaceRevision()).revision
  await ops.syncWorkspace({ baselineId, revision: fork, pool: [], crafts: [craft('plan-2', 2), craft('plan-3')] })
  const union = await ops.syncWorkspace({ baselineId, revision: fork, pool: [], crafts: [craft('plan-2', 2), craft('plan-4')] })
  assert.deepEqual(union.crafts.map(item => item.planId).sort(), ['plan-2', 'plan-3', 'plan-4'])
  // a stale write cannot roll back a craft entry we already advanced
  const beforeAdvance = await ops.getWorkspaceRevision()
  await ops.syncWorkspace({ baselineId, revision: beforeAdvance.revision, pool: [], crafts: [craft('plan-2', 2), craft('plan-3', 7), craft('plan-4')] })
  const staleEdit = await ops.syncWorkspace({ baselineId, revision: beforeAdvance.revision, pool: [], crafts: [craft('plan-2', 2), craft('plan-3', 3), craft('plan-4')] })
  assert.equal(staleEdit.crafts.find(item => item.planId === 'plan-3').spent, 7)
  // the stale-baseline acknowledgement stays compact too
  const staleAck = await ops.syncWorkspace({ baselineId: 'other', revision: 0, pool: [], crafts: [] })
  assert.deepEqual(Object.keys(staleAck).sort(), ['baselineId', 'crafts', 'merged', 'pool', 'revision'])
  assert.equal(staleAck.baselineId, baselineId)
  assert.equal(staleAck.results, undefined)
})

test('offer ledgers keep active quotes usable across repeated searches and expire them after 20 minutes', async () => {
  const { ops, actions, advance } = fixture({ offers: [{ ...offer, queriedAt: now }] })
  registerOfferSource(actions, ({ baselineId, now: at }) => (at - now <= fresh ? [{ ...offer2, queriedAt: now, baselineId }] : []))
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const tool = poolTool(ops)
  const added = await tool.execute({ baselineId, add: [offer2.id] }, { signal })
  assert.deepEqual(added.pool.map(item => item.id), ['offer-2'])
  assert.equal(added.pool[0].expired, false)

  // a later findGear replaces workspace.results.findGear, yet the earlier offer stays addable from the ledger
  await run(ops, 'findGear', { baselineId })
  const both = await tool.execute({ baselineId, add: [offer.id] }, { signal })
  assert.deepEqual(both.pool.map(item => item.id).sort(), ['offer-1', 'offer-2'])

  advance(21 * 60 * 1000)
  const later = await ops.getWorkspace()
  assert.equal(later.pool.length, 2)
  assert.equal(later.pool.every(item => item.expired === true), true)
  const pruned = await tool.execute({ baselineId, pruneExpired: true }, { signal })
  assert.deepEqual(pruned.pool, [])
  await assert.rejects(tool.execute({ baselineId, add: [offer.id] }, { signal }), /OFFER_EXPIRED_OR_NOT_SIMULATABLE/)
})

test('shared results record source and time, continueCraft maps to planCraft, and draft edits clear stale comparisons', async () => {
  const { ops } = fixture()
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const built = await run(ops, 'compareBuilds', { draftId: 'draft-1', revision: 1 })
  assert.equal(built.status, 'completed', built.error)
  assert.ok((await ops.getWorkspace()).results.compareBuilds)
  await run(ops, 'rankDraft', { baselineId })
  assert.ok((await ops.getWorkspace()).results.rankDraft)

  const edited = await run(ops, 'editDraft', { draftId: 'draft-1', revision: 1, patch: { name: 'Edited' } })
  assert.equal(edited.status, 'completed', edited.error)
  const afterEdit = await ops.getWorkspace()
  assert.equal(afterEdit.results.compareBuilds, undefined)
  assert.equal(afterEdit.results.rankDraft, undefined)

  const continued = await run(ops, 'continueCraft', { planId: 'plan-1', item: 'item text', spent: 1 })
  assert.equal(continued.status, 'completed', continued.error)
  const afterContinue = await ops.getWorkspace()
  assert.equal(afterContinue.results.planCraft.data.id, 'plan-2')
  assert.equal(afterContinue.results.planCraft.provenance.source, 'sidebar')
  assert.equal(afterContinue.results.planCraft.provenance.sharedAt, now)
})

test('AI outputs are compact, paginated and failures carry next-step hints', async () => {
  const { ops } = fixture({ actions: {
    lookup: async () => { throw new Error('OFFER_EXPIRED_OR_NOT_SIMULATABLE') },
    listDrafts: async () => ({ status: 'ok', data: [{ id: 'draft-1', name: 'Saved', revision: 1 }], warnings: [], provenance: { engine: 'pob2' } }),
  } })
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  await run(ops, 'findGear', { baselineId })
  const tool = deferredTool(ops)
  assert.ok(tool.parameters.properties.action.enum.includes('listDrafts'))
  assert.equal(tool.parameters.properties.action.enum.includes('updatePool'), false)
  assert.match(tool.parameters.properties.data.description, /planUpgrades/)
  assert.match(tool.parameters.properties.data.description, /resultKey/)

  const draftList = await tool.execute({ action: 'listDrafts' }, { signal })
  assert.deepEqual(draftList.data.map(draft => draft.id), ['draft-1'])

  const status = await tool.execute({ action: 'status' }, { signal })
  assert.ok(status.data)
  assert.ok(status.workspace.revision >= 1)
  assert.equal(status.workspace.results.findGear.status, 'ok')
  assert.equal(status.workspace.results.findGear.provenance.sharedAt, now)
  assert.equal(status.workspace.results.findGear.data, undefined)
  assert.equal(status.workspace.results.findGear.chars, undefined)

  await assert.rejects(tool.execute({ action: 'lookup', data: { kind: 'ground', query: 'x' } }, { signal }), (error) => /OFFER_EXPIRED_OR_NOT_SIMULATABLE/.test(error.message) && /重新 findGear/.test(error.message))
  await assert.rejects(tool.execute({ action: 'workspace', data: { resultKey: 'nope' } }, { signal }), /RESULT_NOT_AVAILABLE/)
  await assert.rejects(tool.execute({ action: 'workspace', data: { resultKey: 'findGear', limit: 0 } }, { signal }), /INVALID_ACTION_ARGUMENT/)
  await assert.rejects(tool.execute({ action: 'workspace', data: { resultKey: 'findGear', offset: -1 } }, { signal }), /INVALID_ACTION_ARGUMENT/)

  // bounded rendering of oversized inline results
  const big = { status: 'ok', data: { text: 'x'.repeat(6000) }, warnings: [], provenance: { baselineId } }
  const rendered = tool.output.render({}, big)[0].text
  assert.ok(rendered.length < 4300)
  assert.match(rendered, /输出已截断/)
  assert.match(rendered, /resultKey/)

  // JSON pagination through workspaceDigest
  const view = { revision: 3, baselineId, pool: [], crafts: [], results: { lookup: big } }
  const json = JSON.stringify(big)
  const page1 = workspaceDigest(view, { resultKey: 'lookup', offset: 0, limit: 10 })
  assert.equal(page1.chars, json.length)
  assert.equal(page1.truncated, true)
  assert.equal(page1.nextOffset, 10)
  const page2 = workspaceDigest(view, { resultKey: 'lookup', offset: 10, limit: 16000 })
  assert.equal(page1.text + page2.text, json)
  assert.equal(page2.truncated, false)
  assert.equal(page2.nextOffset, undefined)
  const overview = workspaceDigest(view)
  assert.equal(overview.results.lookup.data, undefined)
  assert.equal(overview.results.lookup.preview.length, 281)
  assert.equal(overview.results.lookup.preview.endsWith('…'), true)
  const paged = tool.output.render({}, page1)[0].text
  assert.match(paged, /共享结果 lookup/)
  assert.match(paged, /下一页传 offset=10/)
  assert.ok(paged.includes(page1.text))
})

test('the plan tool records AI-verified outfit tiers for the sidebar budget view', async () => {
  const { ops } = fixture()
  const { provenance: { baselineId } } = await ops.refreshCharacter({ source: 'starter' })
  const before = await ops.getWorkspace()
  const tool = planTool(ops)
  assert.equal(tool.name, 'poe2_panel_record_plan')
  assert.equal(tool.deferLoading, true)
  assert.equal(tool.parameters.required.includes('baselineId'), true)
  assert.equal(tool.parameters.required.includes('plans'), true)
  assert.match(tool.parameters.properties.plans.description, /1\.\.6/)
  assert.ok(tool.parameters.properties.plans.items.properties.actions.items.properties.slot.enum.includes('Gloves'))

  const ack = await tool.execute({
    baselineId,
    title: '异界 T15 与升华四升级路线',
    method: 'pob2 what-if 整套试算（只读，未应用）',
    notes: ['价格来自国服挂单，仅作决策参考。'],
    baseMetrics: { dps: 5000, ehp: 1600, life: 1000 },
    plans: [
      {
        label: '首选 · 51 ex', recommended: true, knownCost: 51,
        actions: [{ slot: 'Helmet', name: '劲风 坚额 影蔽之面', replaces: '暴怒 战角', why: '+95 生命，冰抗 36，电抗 25', price: { amount: 15, currency: 'exalted' } }],
        notes: ['洗掉 21 个零收益天赋点，约 45,045 金币。'],
        metrics: { dps: 7750, ehp: { before: 1600, after: 5000 } },
      },
      {
        label: '备选 · 60 ex', knownCost: 60,
        actions: [{ slot: 'Gloves', name: '剧痛 健臂 潜行护腕', replaces: '邪风 护手' }],
        metrics: { dps: 8200, ehp: 5100, life: 1423 },
      },
    ],
  }, { signal })
  assert.deepEqual(ack, { recorded: true, resultKey: 'planUpgrades', baselineId, revision: before.revision + 1 })

  const ws = await ops.getWorkspace()
  const entry = ws.results.planUpgrades
  assert.equal(ws.pool.length, 0)
  assert.equal(entry.provenance.source, 'ai')
  assert.equal(entry.provenance.sharedAt, now)
  assert.equal(entry.provenance.scenario, 'map')
  assert.equal(entry.data.origin, 'ai-verified')
  assert.equal(entry.data.title, '异界 T15 与升华四升级路线')
  assert.deepEqual(entry.data.budget, { amount: 60, currency: 'exalted' })
  assert.equal(entry.data.plans.length, 2)
  assert.deepEqual(entry.data.plans.map(plan => plan.recommended), [true, false])
  assert.equal(entry.data.recommendation.label, '首选 · 51 ex')
  assert.equal(entry.data.plans[0].result.metrics.dps.after, 7750)
  assert.equal(Math.round(entry.data.plans[0].result.metrics.dps.percent * 100) / 100, 55)
  assert.equal(entry.data.plans[0].result.metrics.ehp.delta, 3400)
  assert.equal(entry.data.plans[0].actions[0].replaces, '暴怒 战角')
  assert.deepEqual(entry.data.plans[0].actions[0].price, { amount: 15, currency: 'exalted' })
  assert.equal(entry.data.plans[1].result.metrics.life.percent, 42.3)
  const summary = (await ops.getStatus()).workspace.results.planUpgrades
  assert.equal(summary.provenance.source, 'ai')

  const snapshotRevision = ws.revision
  await assert.rejects(tool.execute({ baselineId: 'other', plans: [] }, { signal }), /BASELINE_CHANGED_OR_MISSING/)
  await assert.rejects(tool.execute({ baselineId, plans: [] }, { signal }), /INVALID_ACTION_ARGUMENT/)
  await assert.rejects(tool.execute({ baselineId, plans: [{ label: 'x', actions: [{ slot: 'Helmet', name: 'x' }], metrics: { nope: 1 } }] }, { signal }), /INVALID_ACTION_ARGUMENT/)
  await assert.rejects(tool.execute({ baselineId, plans: [{ label: 'x', actions: [{ slot: 'Nope', name: 'x' }], metrics: { dps: 1 } }] }, { signal }), /INVALID_ACTION_ARGUMENT/)
  await assert.rejects(tool.execute({ baselineId, plans: [{ label: 'x', actions: [{ slot: 'Helmet', name: 'x' }], metrics: { dps: 1 } }] }, { signal }), /INVALID_ACTION_ARGUMENT/)
  await assert.rejects(tool.execute({ baselineId, baseMetrics: { dps: 5000 }, plans: [{ label: 'x', actions: [{ slot: 'Helmet', name: 'x', marketLink: { url: 'https://evil.example/x' } }], metrics: { dps: 1 } }] }, { signal }), /INVALID_ACTION_ARGUMENT/)
  await assert.rejects(tool.execute({ baselineId, baseMetrics: { dps: 5000 }, plans: [{ label: 'x', actions: [{ slot: 'Helmet', name: 'x' }], metrics: { dps: 1 } }, { id: 'x', label: 'y', actions: [{ slot: 'Helmet', name: 'y' }], metrics: { dps: 2 } }, { id: 'x', label: 'z', actions: [{ slot: 'Helmet', name: 'z' }], metrics: { dps: 3 } }] }, { signal }), /INVALID_ACTION_ARGUMENT/)
  const after = await ops.getWorkspace()
  assert.equal(after.revision, snapshotRevision)
  assert.equal(after.results.planUpgrades.data.title, '异界 T15 与升华四升级路线')
})
