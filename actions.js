import { createHash, randomUUID } from 'node:crypto'
import { registerOfferSource, withInputFile } from './operations.js'
import { createDraftActions, getBaseline } from './drafts.js'
import { characterModel, finite, integer, marketSnapshot, normalizeCraft, parseBudget, slot, text } from './model.js'
import { planBudget } from './budget.js'
import { buildSource } from './runtime.js'
import { localizeGround } from './ground-zh.js'

const FRESH_MS = 20 * 60 * 1000
const PORTFOLIO_SLOTS = ['Amulet', 'Belt', 'Boots', 'Helmet', 'Gloves', 'Body Armour', 'Ring 1', 'Ring 2', 'Weapon 1', 'Weapon 2']
const NINJA_PRESETS = ['sleeper','zoom_mapper','league_start','boss_killer','hc_tank']
const NINJA_SORTS = ['dps','ehp','level','es','life','sleeper','mobility']
export function result(data, { baseline, provenance, warnings = [], status = 'ok' } = {}) {
  return { status, data, warnings, provenance: { engine: 'pob2', ...baseline?.provenance, ...provenance } }
}
const lines = (value, maximum = 6) => {
  const values = Array.isArray(value) ? value : typeof value === 'string' ? value.split(/\r?\n/).filter(v => v.trim()) : []
  if (values.length > maximum) throw new Error('TOO_MANY_TARGETS')
  return values.map(value => text(value))
}
const withoutText = ({ itemText, ...record }) => ({ ...record, tryable: Boolean(itemText) })
const remainingBudget = (budget, spent) => budget && spent?.currency === budget.currency ? Math.max(0, budget.amount - spent.amount) : null
const itemStateId = (item) => item && createHash('sha256').update(JSON.stringify([item.baseType,item.ilvl,item.rarity,item.corrupted,item.sanctified,
  ...['prefixes','suffixes','implicits'].map(key=>(item[key]||[]).map(mod=>[mod.modId,mod.rawText,mod.fractured,mod.isCrafted,mod.isDesecrated]).map(row=>JSON.stringify(row)).sort())])).digest('hex')

export function createActions({ pob, brain, checkVersions, applyUpdates, legacyWorkbench, supportEditor }) {
  const draft = createDraftActions(pob,{ legacyWorkbench, supportEditor })
  const offers = new Map()
  const craftPlans = new Map()
  const baseTranslations = new Map()
  const BASE_TRANSLATION_LIMIT = 512
  let latestMarket
  function retain(store, data, max) {
    while (store.size >= max) store.delete(store.keys().next().value)
    const key = randomUUID()
    store.set(key, { ...data, id: key })
    return store.get(key)
  }
  async function resolveBaseName(baseType, ctx) {
    if (typeof baseType !== 'string') return null
    const term = baseType.trim()
    if (!term || term.length > 120 || term.startsWith('-') || /[\u0000-\u001f\u007f]/.test(term)) return null
    if (baseTranslations.has(term)) {
      const cached = baseTranslations.get(term)
      baseTranslations.delete(term)
      baseTranslations.set(term, cached)
      return cached
    }
    let translated = null
    try {
      const data = await pob.run(['data', 'translate', term, '--realm', 'cn'], { signal: ctx?.signal })
      translated = (Array.isArray(data?.items) ? data.items : []).find(row => row?.domain === 'base' && row?.localized === term && typeof row?.en === 'string' && row.en.trim())?.en.trim() || null
    } catch (error) {
      if (ctx?.signal?.aborted) throw error
    }
    if (translated) {
      baseTranslations.delete(term)
      baseTranslations.set(term, translated)
      while (baseTranslations.size > BASE_TRANSLATION_LIMIT) baseTranslations.delete(baseTranslations.keys().next().value)
    }
    return translated
  }
  function selectedOffer(id, baseline, now) {
    const offer = offers.get(id)
    if (!offer || !offer.itemText || offer.baselineId !== baseline.provenance.baselineId || now - offer.queriedAt > FRESH_MS) throw new Error('OFFER_EXPIRED_OR_NOT_SIMULATABLE')
    return offer
  }
  const prepare = async (id, ctx, { gate = false } = {}) => {
    const baseline = await getBaseline(ctx.state, id)
    if (gate) await draft.prepare(baseline, ctx)
    else await pob.load(baseline.code, 'compare', ctx)
    return baseline
  }
  async function solveCraft({mode,base,item,ilvl,required,flexible,budget,inspected,spent=null},ctx) {
    const argv=[...required.flatMap(goal=>['--want',goal]),...flexible.flatMap(goal=>['--flex',goal])]
    const now=ctx.clock()
    const sourceState=itemStateId(inspected)
    let raw
    if (inspected?.corrupted===true || inspected?.sanctified===true || inspected?.staleBaseWarning) {
      raw={ baseType:inspected.baseType,ilvl:inspected.ilvl,patch:inspected.patch,feasible:false,infeasibleReason:'CRAFT_ITEM_NOT_MUTABLE_IN_STANDARD_ROUTE' }
    } else {
      try {
        raw=item ? await withInputFile(item,file=>pob.run(['craft','next-v2','--file',file,...argv],ctx),{maxBytes:65536}) : await pob.run(['craft','plan-v2','--base',text(base),'--ilvl',String(integer(ilvl,1,100)),...argv],ctx)
      } catch (error) {
        if (!['POE2-UNKNOWN-TARGET','POE2-INVALID-ARGS','POE2-INFEASIBLE'].includes(error.code)) throw error
        raw={baseType:inspected?.baseType||base,ilvl:inspected?.ilvl||Number(ilvl),patch:inspected?.patch,feasible:false,infeasibleReason:error.code}
      }
    }
    const data=normalizeCraft(raw,{mode,hasItem:Boolean(item),now})
    const cap=remainingBudget(budget,spent)
    if (cap===0&&data.decision!=='targetMet'&&data.feasible) data.decision='stopBudget'
    data.prerequisites=inspected?{rarity:inspected.rarity,openPrefixes:inspected.openPrefixes,openSuffixes:inspected.openSuffixes,corrupted:inspected.corrupted,sanctified:inspected.sanctified,warnings:inspected.legalityIssues||[]}:null
    const entry=retain(craftPlans,{data,at:now,input:{mode,required,flexible,budget},sourceState,spent},32)
    return result({...data,id:entry.id,budget,spent,remaining:cap},{warnings:data.warnings,provenance:{gamePatch:data.patch,queriedAt:entry.at}})
  }
  const actions = {
    listDrafts: draft.listDrafts, createDraft: draft.createDraft, migrateLegacyDraft:draft.migrateLegacyDraft, editDraft: draft.editDraft, undoDraft: draft.undoDraft,
    exportDraft: draft.exportDraft, compareBuilds: draft.compareBuilds, rankDraft: draft.rankDraft,
    async diagnose({ baselineId }, ctx) {
      const baseline = await prepare(baselineId, ctx)
      const data = await draft.run(['diagnose'], ctx)
      return result({ findings: data.findings, gate: data.redTextGate, unsupported: data.audit?.unsupportedMods, quests: data.audit?.questRewards, notes: data.notes, character: characterModel(data.summary) }, { baseline, provenance: { engineBuild: data.versionStamp?.pob2Version, gamePatch: data.versionStamp?.gamePatch, dataVersion: data.versionStamp?.treeVersion } })
    },
    async spirit({ baselineId }, ctx) {
      const baseline = await prepare(baselineId, ctx)
      const diagnosis = await draft.run(['diagnose'], ctx)
      return result({ reservation: diagnosis.audit?.spirit || null, recommendations: await draft.run(['spirit'], ctx) }, { baseline })
    },
    async lookup({ kind, query }, ctx) {
      const term = text(query)
      if (!['ground', 'gem', 'unique', 'mod', 'base', 'rune', 'tree', 'companion', 'supports'].includes(kind)) throw new Error('INVALID_LOOKUP_KIND')
      const args = kind === 'ground' ? ['ground', '-q', term, '--limit', '6'] : ['data', kind, term]
      if (kind !== 'ground') args.push('--realm', 'cn')
      if (kind !== 'ground' && kind !== 'supports') args.push('--limit', '8')
      const data = await pob.run(args, ctx)
      const localized = kind === 'ground' ? localizeGround(data) : data
      return result(localized, { provenance: { realm: 'cn', queriedAt: ctx.clock(), gamePatch: data.gamePatch || data.enginePatch || data.versionStamp?.gamePatch }, warnings: kind === 'supports' ? ['COMPATIBILITY_NOT_SIMULATED'] : !data.gamePatch && !data.enginePatch ? ['RULE_PATCH_NOT_STAMPED'] : [] })
    },
    async inspectItem({ item }, ctx) {
      return result(await pob.inspect(item, ctx), { provenance: { queriedAt: ctx.clock() } })
    },
    async rankSupports({ baselineId, group }, ctx) {
      const baseline = await prepare(baselineId, ctx, { gate: true })
      return result(await draft.run(['skills', 'supports', '--group', String(integer(group, 1, 100)), '--top', '10', '--max-candidates', '24'], ctx), { baseline })
    },
    async rankRunes({ baselineId, equipmentSlot, metric = 'CombinedDPS' }, ctx) {
      if (!['CombinedDPS','TotalEHP','Spirit'].includes(metric)) throw new Error('INVALID_RUNE_METRIC')
      const selected=equipmentSlot?slot(equipmentSlot):null
      const baseline = await prepare(baselineId, ctx, { gate: true })
      return result(await draft.run(['rune','rank','--metric',metric,...(selected?['--slot',selected]:[])],ctx),{baseline,provenance:{metric,equipmentSlot:selected}})
    },
    async findGear({ baselineId, equipmentSlot, query, kind = 'slot', budget, mustHave, prefer }, ctx) {
      const equip = slot(equipmentSlot)
      const baseline = baselineId ? await getBaseline(ctx.state, baselineId) : null
      const cap = budget ? parseBudget(budget) : null
      const must = lines(mustHave), preferred = lines(prefer)
      let argv
      if (kind === 'slot') {
        if (!baseline) throw new Error('BASELINE_CHANGED_OR_MISSING')
        await draft.prepare(baseline, ctx)
        argv = ['--slot', equip]
      } else if (['name', 'type'].includes(kind)) argv = [`--${kind}`, text(query)]
      else throw new Error('INVALID_MARKET_KIND')
      if (baseline?.provenance.league) argv.push('--league', baseline.provenance.league)
      if (cap) argv.push('--budget', String(cap.amount), '--currency', cap.currency)
      const raw = await pob.run(['trade', 'search', '--realm', 'cn', '--fetch', '15', ...argv], { ...ctx, trade: true })
      const now = ctx.clock()
      const baseNames = new Map()
      if (raw?.realm === 'cn' && raw?.tier === 'L1' && raw?.authTier === 'auth' && !raw?.authFallback && !(Number(raw?.httpStatus) >= 400) && (!baseline?.provenance.league || raw?.league === baseline.provenance.league) && raw?.queryPayload?.query?.status?.option === 'securable') {
        const bases = new Set()
        for (const entry of Array.isArray(raw.rawEntries) ? raw.rawEntries : []) {
          const item = entry?.item
          const rarity = item?.isRelic === true || item?.frameType === 9 ? 'RELIC' : String(item?.rarity || '').toUpperCase()
          if (!item || !['RARE', 'UNIQUE', 'RELIC'].includes(rarity)) continue
          const base = typeof item.baseType === 'string' ? item.baseType.trim() : ''
          if (base) bases.add(base)
        }
        for (const base of bases) {
          const translated = await resolveBaseName(base, ctx)
          if (translated) baseNames.set(base, translated)
        }
      }
      const snapshot = marketSnapshot(raw, { queriedAt: now, equipmentSlot: equip, expectedLeague: baseline?.provenance.league, baseNames })
      const matches = (offer, term) => offer.mods.some(mod => mod.toLowerCase().includes(term.toLowerCase()))
      const matching = snapshot.data.filter(offer => (!cap || offer.price.currency === cap.currency && offer.price.amount <= cap.amount) && must.every(term => matches(offer, term)))
      matching.sort((a, b) => preferred.filter(term => matches(b, term)).length - preferred.filter(term => matches(a, term)).length)
      const data = matching.slice(0, 3).map(offer => withoutText(retain(offers, { ...offer, listingId: offer.id, kind: 'buy', realm: 'cn', league: snapshot.league, queriedAt: now, baselineId }, 120)))
      const output=result({ offers: data, search: snapshot.search, fetched: snapshot.data.length, cap, live: Boolean(snapshot.live) }, { baseline, warnings: [...snapshot.warnings, ...(snapshot.live && !matching.length ? ['NO_MATCHING_OFFERS'] : []), ...(must.length ? ['SEARCH_LINK_MAY_EXCLUDE_LOCAL_AFFIX_FILTERS'] : [])], provenance: { realm: 'cn', league: snapshot.league, queriedAt: now } })
      if (baselineId && snapshot.live) latestMarket=output
      return output
    },
    async readLastMarket({baselineId},ctx) {
      const baseline=await getBaseline(ctx.state,baselineId)
      const at=latestMarket?.provenance?.queriedAt, now=ctx.clock()
      return latestMarket?.provenance?.baselineId===baselineId&&Number.isFinite(at)&&now-at<=FRESH_MS&&at<=now ? latestMarket : result(null,{baseline,warnings:['NO_FRESH_SHARED_MARKET']})
    },
    async compareGear({ baselineId, offerIds, equipmentSlot, item, scenario = 'map' }, ctx) {
      const baseline = await getBaseline(ctx.state, baselineId)
      const now = ctx.clock()
      const entries = offerIds ? offerIds.slice(0, 3).map(id => selectedOffer(id, baseline, now)) : [{ equipmentSlot: slot(equipmentSlot), itemText: item, id: 'pasted' }]
      if (!entries.length) throw new Error('NO_EQUIPMENT_CANDIDATE')
      const captured = await draft.capture(baseline, scenario, ctx)
      const compared = []
      for (const entry of entries) compared.push({ id: entry.id, name: entry.name, comparison: await draft.compareOutfit(baseline, [entry], scenario, ctx, captured) })
      return result(compared, { baseline, provenance: { scenario, queriedAt: now } })
    },
    async planUpgrades({ baselineId, totalBudget, offerIds, crafts = [], exPerDiv, exPerChaos, scenario = 'map', autoSearch = false, searchSlots, mustHave, prefer, resistanceFloor }, ctx) {
      const started=ctx.clock()
      const baseline = await getBaseline(ctx.state, baselineId)
      const budget=parseBudget(totalBudget)
      const floor=resistanceFloor===undefined||resistanceFloor===''?undefined:integer(resistanceFloor,0,90)
      if (offerIds != null && !Array.isArray(offerIds) || !Array.isArray(crafts)) throw new Error('INVALID_CANDIDATE_POOL')
      const searched = []
      const automaticOffers = []
      let targets=[]
      if (autoSearch === true) {
        targets = searchSlots == null ? PORTFOLIO_SLOTS : [...new Set(lines(searchSlots, PORTFOLIO_SLOTS.length).map(slot))]
        if (targets.length) ctx.report?.('searchMarket',0,targets.length)
        for (const equipmentSlot of targets) {
          ctx.signal?.throwIfAborted()
          try {
            const found = await actions.findGear({ baselineId, equipmentSlot, mustHave, prefer }, ctx)
            searched.push({ equipmentSlot, available: found.data.offers.length, warnings: found.warnings })
            ctx.report?.('searchMarket',searched.length,targets.length)
            automaticOffers.push(...found.data.offers.filter(offer => offer.tryable).map(offer => offer.id))
            if (!found.data.live) break
          } catch (error) {
            ctx.signal?.throwIfAborted()
            const code = error.code || (/^[A-Z0-9_ -]{3,80}(?: \(\d+\))?$/.test(error.message || '') ? error.message : 'CN_SEARCH_NOT_COMPLETED')
            searched.push({ equipmentSlot, available: 0, warnings: [code] })
            ctx.report?.('searchMarket',searched.length,targets.length)
            break
          }
        }
      }
      const now = ctx.clock()
      const dropped = []
      const entries = [...new Set([...(offerIds || []).slice(0, 20), ...automaticOffers])].flatMap(id => {
        try { return [selectedOffer(id, baseline, now)] } catch { dropped.push(id); return [] }
      }).slice(0,30)
      const league = baseline.provenance.league || entries[0]?.league
      for (const craft of crafts.slice(0, 4)) {
        const plan = craftPlans.get(craft.planId)
        if (!plan?.data?.feasible || now - plan.at > FRESH_MS) throw new Error('CRAFT_PLAN_EXPIRED_OR_INFEASIBLE')
        const parsed = await pob.inspect(craft.item, ctx)
        const base = parsed.baseType || parsed.item?.baseType
        if (!base || base !== plan.data.base) throw new Error('CRAFT_OUTCOME_BASE_NOT_MATCHED')
        const reserve = craft.reserve ? { ...parseBudget(craft.reserve), checkedAt: now } : null
        entries.push({ id: craft.planId, kind: 'craft', name: plan.data.base, realm: 'cn', league, equipmentSlot: slot(craft.equipmentSlot), itemText: craft.item, reserve, craft: { firstStep: plan.data.routes[0]?.steps[0], hypothetical: true, route: plan.data.routes[0]?.steps.slice(0,16) } })
      }
      const quote = finite(exPerDiv) || finite(exPerChaos) ? { realm: 'cn', league, checkedAt: now, source: 'user', exPer: { divine: exPerDiv, chaos: exPerChaos } } : null
      const captured = entries.length && league ? await draft.capture(baseline, scenario, ctx) : null
      const planned = captured ? await planBudget({ budget: totalBudget, candidates: entries, quote, league, now, signal: ctx.signal, onEvaluate:(count,max)=>ctx.report?.('simulateOutfits',count,max), evaluate: (rows) => draft.compareOutfit(baseline, rows, scenario, ctx, captured, floor) }) : { budget, league, plans: [], recommendation:{kind:'keep',budgetFit:'within',knownCost:0,remaining:budget.amount,actions:[]}, evaluated: 0, warnings: ['NO_RESCORABLE_OFFERS'] }
      return result({ ...planned, searched, skippedSlots:targets.slice(searched.length), elapsedMs:Math.max(0,ctx.clock()-started), droppedOffers: dropped.length }, { baseline, warnings: [...new Set([...planned.warnings, ...searched.flatMap(x => x.warnings), ...(dropped.length ? ['EXPIRED_OFFERS_SKIPPED'] : [])])], provenance: { realm: 'cn', league, scenario, queriedAt: now, fxSource: quote?.source } })
    },
    async planCraft({ mode, base, item, ilvl = 82, wants, alternatives, budget }, ctx) {
      if (!['guided', 'endgame'].includes(mode)) throw new Error('INVALID_CRAFT_MODE')
      const required = lines(wants, 6), flexible = lines(alternatives, 4)
      if (!required.length && !flexible.length) throw new Error('CRAFT_TARGET_REQUIRED')
      for (const group of flexible) if (group.split('|').filter(part => part.trim()).length < 2) throw new Error('INVALID_FLEX_GOAL')
      const capped=budget?parseBudget(budget):null
      const inspected = item ? await pob.inspect(item, ctx) : null
      return solveCraft({mode,base,item,ilvl,required,flexible,budget:capped,inspected},ctx)
    },
    async continueCraft({planId,item,spent},ctx) {
      const prior=craftPlans.get(planId)
      if (!prior?.data?.feasible || ctx.clock()-prior.at>FRESH_MS) throw new Error('CRAFT_PLAN_EXPIRED_OR_INFEASIBLE')
      const paid=spent?parseBudget(spent):prior.spent
      const inspected=await pob.inspect(item,ctx)
      if (!prior.data.base || inspected.baseType!==prior.data.base || inspected.ilvl!==prior.data.ilvl) throw new Error('CRAFT_READBACK_WRONG_BASE')
      if (itemStateId(inspected)===prior.sourceState) {
        const budget=prior.input.budget, remaining=remainingBudget(budget,paid)
        const entry=paid===prior.spent?prior:retain(craftPlans,{...prior,spent:paid},32)
        const decision=prior.data.decision==='targetMet'?'targetMet':remaining===0?'stopBudget':'unchanged'
        return result({...prior.data,id:entry.id,decision,budget,spent:paid,remaining},{warnings:['CRAFT_ITEM_UNCHANGED',...prior.data.warnings],provenance:{gamePatch:prior.data.patch,queriedAt:prior.at}})
      }
      return solveCraft({...prior.input,item,inspected,spent:paid},ctx)
    },
    async ninjaReference({ kind, query, filter = {} }, ctx) {
      if (!brain) throw new Error('NINJA_REFERENCE_UNAVAILABLE')
      if (!['search', 'snapshots', 'character', 'sync'].includes(kind)) throw new Error('INVALID_REFERENCE_KIND')
      let args=[]
      if (kind==='search') {
        if (!filter || typeof filter!=='object' || Array.isArray(filter)) throw new Error('INVALID_NINJA_FILTER')
        const { kind: characterClass, ascendancy, unique, preset, sort, limit }=filter
        if ((preset&&!NINJA_PRESETS.includes(preset))||(sort&&!NINJA_SORTS.includes(sort))) throw new Error('INVALID_NINJA_FILTER')
        for (const [flag,value] of [['--skill',query],['--class',characterClass],['--ascendancy',ascendancy],['--unique',unique]]) {
          if (!value) continue
          const term=text(value)
          if (term.startsWith('--')) throw new Error('INVALID_NINJA_FILTER')
          args.push(flag,term)
        }
        if (preset) args.push('--preset',preset)
        if (sort) args.push('--sort',sort)
        if (limit) args.push('--limit',String(integer(limit,1,50)))
      }
      if (kind==='character') {
        const parsed=buildSource(query).url
        const url=parsed&&new URL(parsed)
        if (!url || url.hostname!=='poe.ninja' || !/^\/poe2\/builds\/[^/]+\/character\/[^/]+\/[^/]+\/?$/.test(url.pathname) || url.hash) throw new Error('INVALID_NINJA_CHARACTER_URL')
        args=[url.href,'--full']
      }
      if (kind==='sync') args=['--no-force']
      const response = await brain(['--realm', 'international', 'ninja', kind, ...args], { ...ctx, timeoutMs:kind==='sync'?120000:40000 })
      let data=response
      if (kind==='character') {
        let code
        try { code=buildSource(response.pob_code).text } catch { /* A profile without a build is still informative. */ }
        data={ character:response.character, className:response.class_name, ascendancy:response.ascendancy_name, level:response.level, league:response.league, code }
      }
      return result(data, { warnings: ['INTERNATIONAL_REFERENCE_NOT_CN'], provenance: { realm: 'international', engine: 'poe2brain', queriedAt: ctx.clock(), kind } })
    },
    async checkVersions(_params, ctx) {
      return result(await checkVersions(ctx), { provenance: { queriedAt: ctx.clock() } })
    },
    async updateSources(_params, ctx) {
      if (typeof applyUpdates !== 'function') throw new Error('UPDATE_NOT_CONFIGURED')
      return result(await applyUpdates({ signal: ctx.signal }), { provenance: { queriedAt: ctx.clock() } })
    },
  }
  registerOfferSource(actions, ({ baselineId, now }) => [...offers.values()]
    .filter(offer => offer.itemText && offer.baselineId === baselineId && now - offer.queriedAt <= FRESH_MS)
    .map(withoutText))
  return actions
}
