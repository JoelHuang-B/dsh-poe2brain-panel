import { randomUUID } from 'node:crypto'
import { isDeepStrictEqual } from 'node:util'
import { withInputFile } from './operations.js'
import { characterModel, compareModels, finite, integer, rankOutfit, slot, text } from './model.js'
import { transplantSupportIdentity } from './runtime.js'

const TARGET = ['--target', 'compare']
function mainSkillOf(skills) {
  const groups = Array.isArray(skills.groups) ? skills.groups : []
  const group = groups.find(group => group.index === skills.mainSocketGroup && group.isMain && group.enabled !== false && group.slotEnabled !== false)
  const skill = Array.isArray(skills.activeSkillDetails) ? skills.activeSkillDetails.find(skill => skill.isMainGroup && skill.groupIndex === group?.index) : null
  return { id:skill?.skillId, label:skill?.nameZh || skill?.name || (typeof group?.mainActiveSkill === 'string' ? group.mainActiveSkill : undefined) }
}
export const labelOf = (skills) => mainSkillOf(skills).label
const SCENARIOS = { map: { enemyIsBoss: 'None', resistancePenalty: -60 }, boss: { enemyIsBoss: 'Pinnacle', resistancePenalty: -60 } }
const RED_MESSAGE = 'RED_TEXT_CONFIRMATION_REQUIRED'
const ATTRIBUTES = [['strVal','reqStr'],['dexVal','reqDex'],['intVal','reqInt']]
export function requirementReadback(data) {
  // Compare the live, pre-suggestion build against PoB2's effective requirements.
  // The optimizer's suggested/after state is not the player's equipped build.
  if (data?.evalMode !== 'live_cow' || !data.cowRollbackVerified || data.applied !== false || !data.before) return { met:null, attributes:null }
  const attributes = Object.fromEntries(ATTRIBUTES.map(([key, req]) => [key.slice(0,3), { current: data.before[key], required: data.before[req] }]))
  const values = Object.values(attributes)
  return { met: values.every(row=>finite(row.current)&&finite(row.required)) ? values.every(row=>row.current>=row.required) : null, attributes }
}

function transitionReadback(a,b) {
  if (!Array.isArray(a?.tree?.allocatedNodes) || !Array.isArray(b?.tree?.allocatedNodes)) return null
  const before = new Set(a.tree.allocatedNodes), after = new Set(b.tree.allocatedNodes)
  if (![...before,...after].every(Number.isSafeInteger)) return null
  const items = (snapshot) => new Map((snapshot?.items?.slots || []).flatMap(s => {
    if (!s.active || !s.selItemId) return []
    const item = snapshot.items.items?.find(i=>i.id===s.selItemId)
    return typeof item?.raw==='string' && item.raw ? [[s.name, { label:item.titleZh || item.title || item.baseNameZh || item.baseName, raw:item.raw }]] : []
  }))
  const left = items(a), right = items(b)
  return {
    respecNodes: [...before].filter(id=>!after.has(id)).length,
    addedNodes: [...after].filter(id=>!before.has(id)).length,
    changedGear: [...new Set([...left.keys(),...right.keys()])].filter(slot=>left.get(slot)?.raw!==right.get(slot)?.raw).map(slot=>({ slot, before:left.get(slot)?.label, after:right.get(slot)?.label })),
    currencyCost: null,
  }
}

export function getBaseline(state, expected) {
  return state.read().then(({ baseline }) => {
    if (!baseline || typeof expected !== 'string' || baseline.provenance.baselineId !== expected) throw new Error('BASELINE_CHANGED_OR_MISSING')
    return baseline
  })
}
function draftPublic(draft, activeId) {
  const { code, base, history, ...data } = draft
  return { ...data, baseId: base.provenance.baselineId, canUndo: history.length > 0, stale: base.provenance.baselineId !== activeId }
}

export function createDraftActions(pob, { legacyWorkbench, supportEditor } = {}) {
  let prepared = null
  const load = async (code, opts) => { prepared = null; return pob.load(code, 'compare', opts) }
  const summary = (opts) => pob.summary('compare', opts)
  const run = (argv, opts) => pob.run([...argv, ...TARGET], opts)
  const audit = (opts) => run(['diagnose'], opts)
  const verifyGate = async (opts) => {
    const diagnosis = await audit(opts)
    if (diagnosis.redTextGate?.required) throw new Error(RED_MESSAGE)
    return diagnosis
  }
  const prepare = async (baseline, opts) => {
    await load(baseline.code, opts)
    const diagnosis = await verifyGate(opts)
    if (baseline.provenance.engineBuild && diagnosis.versionStamp?.pob2Version !== baseline.provenance.engineBuild) throw new Error('ENGINE_CHANGED_REFRESH_REQUIRED')
  }
  const examine = async (summaryData, opts) => {
    const selected = mainSkillOf(await run(['skills'], opts))
    return characterModel(summaryData, selected.label, selected.id)
  }
  const readConfig = (opts) => run(['config', '--full'], opts)
  const evaluate = async (opts) => {
    const diag = await audit(opts)
    const model = await examine(diag.summary || await summary(opts), opts)
    const cfg = await readConfig(opts)
    const inputs = cfg.inputs || {}
    const scenarioInputs = Object.fromEntries(Object.keys(inputs).filter(key => !key.startsWith('quest')).sort().map(key => [key, inputs[key]]))
    let requirements = { met:null, attributes:null }
    if (diag.redTextGate?.required === false) {
      try { requirements = requirementReadback(await run(['fix-gaps'], opts)) }
      catch { opts.signal?.throwIfAborted() }
    }
    return { model, cfg: JSON.stringify([scenarioInputs, cfg.vars?.enemyIsBoss, cfg.vars?.resistancePenalty, cfg.customMods || '']), gate: diag.redTextGate?.required !== false, requirements }
  }
  const comparison = (a, b, mode) => ({ ...compareModels(a.model, b.model, { mode, setupMatched: a.cfg === b.cfg, gateA: a.gate, gateB: b.gate, requirementsA: a.requirements.met, requirementsB: b.requirements.met }), attributeRequirements: { before:a.requirements.attributes, after:b.requirements.attributes } })
  const applyScenario = async (scenario, opts) => {
    const config = SCENARIOS[scenario]
    if (!config) throw new Error('INVALID_SCENARIO')
    try { await pob.spec({ configVars: config }, 'compare', opts) }
    catch (error) { if (error.code !== 'POE2-NO-OP') throw error }
    const observed = await readConfig(opts)
    if (Object.entries(config).some(([key,value]) => (observed.inputs?.[key] ?? observed.vars?.[key]) !== value)) throw new Error('SCENARIO_READBACK_MISMATCH')
  }
  const verified = async (op) => {
    const out = await op
    if (out?.applied !== true || out?.verified !== true) throw new Error('DRAFT_MUTATION_NOT_VERIFIED')
    return out
  }
  const equipment = (equipmentSlot, item, opts) => withInputFile(item, (file) => verified(run(['what-if', 'equip', '--slot', slot(equipmentSlot), '--item-file', file, '--apply'], opts)), { maxBytes: 65536 })
  const skillGroups = async (opts) => (await run(['skills','--full','--fields','groups'],opts)).groups
  const supportName = current => current.normalize('NFKC').trim().toLowerCase()
  const supportGuard = async (ctx) => {
    const { allocatedNodes, activeSpecId, weaponSetState } = await run(['tree','inspect'],ctx)
    const { items, slots, activeItemSetId } = await run(['items','--full','--include-raw'],ctx)
    const { inputs, vars, activeConfigSetId, customMods } = await readConfig(ctx)
    if (!Array.isArray(allocatedNodes)||!Array.isArray(items)||!Array.isArray(slots)||!inputs||!vars) throw new Error('SUPPORT_STATE_NOT_VERIFIED')
    const raws=new Map(items.map(item=>[item.id,item.raw]))
    return {
      allocatedNodes:[...allocatedNodes].sort((a,b)=>a-b),activeSpecId,
      weapons:[weaponSetState?.activeWeaponSet,weaponSetState?.nodeModes],
      activeItemSetId, items:items.map(item=>item.raw).sort(), slots:slots.map(entry=>[entry.name,entry.active,raws.get(entry.selItemId)]),
      inputs,vars,activeConfigSetId,customMods,
    }
  }
  async function replaceSupport(change, ctx) {
    if (!supportEditor) throw new Error('SUPPORT_EDITOR_NOT_CONFIGURED')
    const group = integer(change.group,1,100), index = integer(change.gem,1,20), support = text(change.support,100)
    const before = await skillGroups(ctx)
    const socket = before?.find(entry=>entry.index===group)
    const prior = socket?.gems?.find(entry=>entry.index===index)
    if (prior?.support !== true || typeof prior.name !== 'string' || !prior.skillId || socket.gems.filter(entry=>entry.name===prior.name).length !== 1) throw new Error('SUPPORT_SLOT_NOT_VERIFIED')
    if ([prior.name,prior.nameZh].some(name=>typeof name==='string'&&supportName(name)===supportName(support))) throw new Error('NO_DRAFT_CHANGE')
    const beforeState=await supportGuard(ctx)
    const { xml } = await run(['export','--format','xml','--fields','xml'],ctx)
    const edited = await supportEditor({xml,group,oldName:prior.name,support},ctx)
    if (!edited) throw new Error('SUPPORT_EDITOR_EXPORT_INVALID')
    await load(edited,ctx)
    const { xml: editedXml } = await run(['export','--format','xml','--fields','xml'],ctx)
    await load(transplantSupportIdentity(xml,editedXml,{group,index,priorSkillId:prior.skillId}),ctx)
    const after = await skillGroups(ctx)
    const next = after?.find(candidate=>candidate.index===group)?.gems?.find(entry=>entry.index===index)
    const strip = (value)=>value.map(entry=>({...entry,gems:entry.gems?.filter(gem=>entry.index!==group||gem.index!==index)}))
    if (next?.support !== true || !next.skillId || next.skillId===prior.skillId || ![next.name,next.nameZh].some(name=>typeof name==='string'&&supportName(name)===supportName(support)) ||
      ['level','quality','enabled','enableGlobal1','enableGlobal2'].some(key=>prior[key]!==next[key]) || !isDeepStrictEqual(strip(before),strip(after))) throw new Error('SUPPORT_READBACK_MISMATCH')
    const { code } = await pob.export('compare',ctx)
    if (!code) throw new Error('DRAFT_EXPORT_FAILED')
    await load(code,ctx)
    if (!isDeepStrictEqual(await skillGroups(ctx),after)) throw new Error('SUPPORT_ROUNDTRIP_MISMATCH')
    if (!isDeepStrictEqual(await supportGuard(ctx),beforeState)) throw new Error('SUPPORT_NON_SKILL_STATE_CHANGED')
    return code
  }
  const transitionSnapshot = async (opts) => {
    try { return { tree:await run(['tree','inspect'], opts), items:await run(['items','--full','--include-raw'], opts) } }
    catch { opts.signal?.throwIfAborted(); return null }
  }
  const stored = async ({ state }, id, revision) => {
    if (typeof id !== 'string' || !/^[0-9a-f-]{36}$/.test(id)) throw new Error('DRAFT_NOT_FOUND')
    const store = await state.read()
    const draft = store.drafts[id]
    if (!draft) throw new Error('DRAFT_NOT_FOUND')
    if (revision !== undefined && draft.revision !== revision) throw new Error('DRAFT_REVISION_CONFLICT')
    return { draft, store }
  }
  const result = (data, baseline, scenario) => ({ status: 'ok', data, warnings: [], provenance: { ...baseline?.provenance, scenario: scenario || baseline?.provenance.scenario } })
  const newDraft = (name, code, base, origin, updatedAt) => ({ id:randomUUID(), name, origin, revision:1, code, base, history:[], updatedAt })
  function ensureDraftSpace(drafts, name) {
    if (Object.keys(drafts).length >= 12) throw new Error('DRAFT_LIMIT')
    if (Object.values(drafts).some(entry => entry.name === name)) throw new Error('DRAFT_NAME_IN_USE')
  }

  return {
    prepare, verifyGate, run, equipment,
    async capture(baseline, scenario, opts) {
      if (prepared?.id === baseline.provenance.baselineId && prepared.scenario === scenario) return prepared.metrics
      await prepare(baseline, opts)
      await applyScenario(scenario, opts)
      const metrics = await evaluate(opts)
      prepared = { id: baseline.provenance.baselineId, scenario, metrics }
      return metrics
    },
    async compareOutfit(baseline, entries, scenario, opts, captured, floor) {
      await load(baseline.code, opts)
      await verifyGate(opts)
      await applyScenario(scenario, opts)
      const before = captured || await evaluate(opts)
      for (const entry of entries) await equipment(entry.equipmentSlot, entry.itemText, opts)
      const after = await evaluate(opts)
      return rankOutfit(comparison(before, after),floor)
    },
    async listDrafts(_params, { state }) {
      const { drafts, baseline } = await state.read()
      return result(Object.values(drafts).map(draft => draftPublic(draft, baseline?.provenance.baselineId)), baseline)
    },
    async createDraft({ baselineId, name, source }, ctx) {
      const base = await getBaseline(ctx.state, baselineId)
      const named = text(name, 64)
      let code = base.code
      if (source) {
        await load(source, ctx)
        code = (await pob.export('compare', ctx)).code
        if (!code) throw new Error('DRAFT_EXPORT_FAILED')
      }
      const draft = newDraft(named,code,base,source ? 'reference' : 'character',ctx.clock())
      const storedState = await ctx.state.update(prev => {
        ctx.signal.throwIfAborted()
        ensureDraftSpace(prev.drafts,named)
        return { ...prev, drafts: { ...prev.drafts, [draft.id]: draft } }
      })
      return result(draftPublic(draft, storedState.baseline?.provenance.baselineId), base)
    },
    async migrateLegacyDraft({ baselineId, name }, ctx) {
      if (!legacyWorkbench) throw new Error('LEGACY_DRAFT_NOT_CONFIGURED')
      const base = await getBaseline(ctx.state,baselineId)
      const sourceId = legacyWorkbench.id
      const current = await ctx.state.read()
      if (Object.hasOwn(current.draftMigrations || {}, sourceId)) {
        const previous = current.drafts[current.draftMigrations[sourceId]]
        if (!previous) throw new Error('LEGACY_DRAFT_ALREADY_MIGRATED')
        return result(draftPublic(previous,baselineId),previous.base)
      }
      const named = text(name,64)
      ensureDraftSpace(current.drafts,named)
      const xml = await legacyWorkbench.read()
      ctx.signal.throwIfAborted()
      await load(xml,ctx)
      const { code } = await pob.export('compare',ctx)
      if (!code) throw new Error('DRAFT_EXPORT_FAILED')
      const draft = newDraft(named,code,base,'legacy',ctx.clock())
      await ctx.state.update(prev => {
        ctx.signal.throwIfAborted()
        if (prev.baseline?.provenance.baselineId !== baselineId) throw new Error('BASELINE_CHANGED_OR_MISSING')
        if (Object.hasOwn(prev.draftMigrations || {},sourceId)) throw new Error('LEGACY_DRAFT_ALREADY_MIGRATED')
        ensureDraftSpace(prev.drafts,named)
        return { ...prev, drafts:{ ...prev.drafts, [draft.id]:draft }, draftMigrations:{ ...prev.draftMigrations, [sourceId]:draft.id } }
      })
      return result(draftPublic(draft,baselineId),base)
    },
    async editDraft({ draftId, revision, change }, ctx) {
      if (!Number.isSafeInteger(revision)) throw new Error('DRAFT_REVISION_REQUIRED')
      const { draft } = await stored(ctx, draftId, revision)
      await load(draft.code, ctx)
      await verifyGate(ctx)
      let verifiedCode
      if (change?.kind === 'equipment') await equipment(change.slot, change.item, ctx)
      else if (change?.kind === 'tree') await verified(run(['what-if', 'tree', '--tree-node', String(integer(change.node, 1, 65535)), '--alloc-mode', String(integer(change.allocMode ?? 0, 0, 3)), '--apply'], ctx))
      else if (change?.kind === 'gem') {
        const args = ['what-if', 'skill', '--gem-group', String(integer(change.group, 1, 100)), '--gem-index', String(integer(change.gem, 1, 20))]
        if (change.level !== undefined && change.level !== '') args.push('--gem-level', String(integer(change.level, 1, 40)))
        if (change.quality !== undefined && change.quality !== '') args.push('--gem-quality', String(integer(change.quality, 0, 50)))
        if (typeof change.enabled === 'boolean') args.push('--gem-enabled', String(change.enabled))
        if (args.length <= 6) throw new Error('NO_DRAFT_CHANGE')
        await verified(run([...args, '--apply'], ctx))
      } else if (change?.kind === 'support') verifiedCode = await replaceSupport(change,ctx)
      else throw new Error('INVALID_DRAFT_CHANGE')
      const code = verifiedCode ?? (await pob.export('compare', ctx)).code
      if (!code || code === draft.code) throw new Error('DRAFT_EXPORT_UNCHANGED')
      const next = { ...draft, code, revision: revision + 1, updatedAt: ctx.clock(), history: [...draft.history.slice(-7), draft.code] }
      const state = await ctx.state.update(prev => {
        ctx.signal.throwIfAborted()
        if (prev.drafts[draftId]?.revision !== revision) throw new Error('DRAFT_REVISION_CONFLICT')
        return { ...prev, drafts: { ...prev.drafts, [draftId]: next } }
      })
      return result(draftPublic(next, state.baseline?.provenance.baselineId), draft.base)
    },
    async undoDraft({ draftId, revision }, ctx) {
      if (!Number.isSafeInteger(revision)) throw new Error('DRAFT_REVISION_REQUIRED')
      const { draft } = await stored(ctx, draftId, revision)
      if (!draft.history.length) throw new Error('NOTHING_TO_UNDO')
      const next = { ...draft, code: draft.history.at(-1), revision: revision + 1, updatedAt: ctx.clock(), history: draft.history.slice(0, -1) }
      const state = await ctx.state.update(prev => {
        ctx.signal.throwIfAborted()
        if (prev.drafts[draftId]?.revision !== revision) throw new Error('DRAFT_REVISION_CONFLICT')
        return { ...prev, drafts: { ...prev.drafts, [draftId]: next } }
      })
      return result(draftPublic(next, state.baseline?.provenance.baselineId), draft.base)
    },
    async exportDraft({ draftId, revision }, ctx) {
      if (!Number.isSafeInteger(revision)) throw new Error('DRAFT_REVISION_REQUIRED')
      const { draft } = await stored(ctx, draftId, revision)
      return result({ draftId, name: draft.name, code: draft.code, revision }, draft.base)
    },
    async compareBuilds({ draftId, revision, scenario = 'map' }, ctx) {
      if (!Number.isSafeInteger(revision)) throw new Error('DRAFT_REVISION_REQUIRED')
      const { draft, store } = await stored(ctx, draftId, revision)
      await load(draft.base.code, ctx)
      await applyScenario(scenario, ctx)
      const base = await evaluate(ctx)
      const baselineInventory = await transitionSnapshot(ctx)
      await load(draft.code, ctx)
      await applyScenario(scenario, ctx)
      const next = await evaluate(ctx)
      const compared = comparison(base, next, 'build')
      const candidateInventory = await transitionSnapshot(ctx)
      return result({ ...compared, draftId, revision, baseSkill: base.model?.selectedSkill, draftSkill: next.model?.selectedSkill, scenario, stale: store.baseline?.provenance.baselineId !== draft.base.provenance.baselineId, transitionCosts: transitionReadback(baselineInventory,candidateInventory) }, draft.base, scenario)
    },
    async rankDraft({ baselineId, draftId, revision, kind, points = 10, nodes }, ctx) {
      if (draftId && !Number.isSafeInteger(revision)) throw new Error('DRAFT_REVISION_REQUIRED')
      const current = draftId ? (await stored(ctx, draftId, revision)).draft : null
      const baseline = current?.base || await getBaseline(ctx.state, baselineId)
      const source = current?.code || baseline.code
      if (!['plan', 'rank-wheels', 'steiner'].includes(kind)) throw new Error('INVALID_TREE_TOOL')
      if (kind === 'steiner' && (!Array.isArray(nodes) || nodes.length < 1 || nodes.length > 12)) throw new Error('INVALID_TREE_TARGETS')
      const targets = kind === 'steiner' ? nodes.map(node=>typeof node==='number'||typeof node==='string'&&/^\d+$/.test(node.trim()) ? integer(typeof node==='string'?node.trim():node,1,65535) : text(node,100)) : null
      await load(source, ctx)
      const diagnosis = await verifyGate(ctx)
      if (!targets) return result({ ...await run(['tree',kind,'--max-points',String(integer(points,1,24))],ctx), draftId, revision },baseline)
      const treeVersion=diagnosis.versionStamp?.treeVersion
      const norm=(value)=>typeof value==='string'?value.normalize('NFKC').trim().replace(/\s+/g,' ').toLowerCase():''
      const limit=24, resolvedNodes=[], unresolvedNodes=[], cache=new Map()
      let activeWheels
      async function provenInActiveTree(row) {
        if (!treeVersion) return false
        if (row.treeVersion != null) return row.treeVersion===treeVersion
        // Some bundled rows (notable_instill) have an ID and a localized alias but no tree stamp.
        // Check the pair against this loaded build rather than borrowing a version from the catalog.
        if (!activeWheels) activeWheels=await run(['tree','rank-wheels','--max-points','24'],ctx)
        if (activeWheels.versionStamp?.treeVersion && activeWheels.versionStamp.treeVersion!==treeVersion) return false
        return (activeWheels.wheels||[]).some(wheel=>wheel.notableIds?.some((id,i)=>id===row.nodeId&&[row.name,row.nameZh,row.zhCn].some(name=>norm(name)&&[wheel.notableNames?.[i],wheel.notableNamesZh?.[i]].some(other=>norm(other)===norm(name)))))
      }
      for (const [index,target] of targets.entries()) {
        if (typeof target==='number') { resolvedNodes.push({nodeId:target}); continue }
        const key=norm(target)
        if (!cache.has(key)) cache.set(key,await pob.run(['data','tree',target,'--realm','cn','--offline','--limit',String(limit)],{...ctx,timeoutMs:6000}))
        const lookup=cache.get(key)
        const rows=lookup.realm==='cn'&&Array.isArray(lookup.items)?lookup.items:[]
        const possible=rows.filter(row=>Number.isSafeInteger(row.nodeId)&&row.nodeId>0&&row.nodeId<=65535&&(!row.treeVersion||row.treeVersion===treeVersion))
        const exact=(row)=>[row.name,row.nameZh,row.zhCn].some(name=>norm(name)===key)
        const unique=(items)=>[...new Map(items.map(row=>[row.nodeId,row])).values()]
        const describe=(row)=>({nodeId:row.nodeId,name:row.name,nameZh:row.nameZh||row.zhCn})
        const matches=unique(possible.filter(exact))
        const ambiguous=matches.length>1||rows.length>=limit||lookup.count>limit
        if (!ambiguous&&matches.length===1&&await provenInActiveTree(matches[0])) { resolvedNodes.push({query:target,...describe(matches[0])}); continue }
        const reason=ambiguous?'TREE_NAME_AMBIGUOUS':rows.some(exact)?'TREE_NAME_VERSION_MISMATCH':'TREE_NAME_NOT_EXACT'
        unresolvedNodes.push({index,query:target,reason,candidates:(matches.length?matches:unique(possible)).slice(0,8).map(describe)})
      }
      if (unresolvedNodes.length) return { ...result({resolvedNodes,unresolvedNodes,draftId,revision},baseline), status:'needsInput' }
      const ids=[...new Set(resolvedNodes.map(row=>row.nodeId))]
      return result({ ...await run(['tree','steiner','--targets',ids.join(',')],ctx), resolvedNodes,draftId,revision },baseline)
    },
  }
}
