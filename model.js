export const SLOTS = ['Weapon 1', 'Weapon 2', 'Helmet', 'Body Armour', 'Gloves', 'Boots', 'Amulet', 'Ring 1', 'Ring 2', 'Belt']
export const finite = (v) => typeof v === 'number' && Number.isFinite(v)
const number = (v) => finite(v) ? v : null
export function text(value, max = 160) {
  if (typeof value !== 'string' || !value.trim() || value.length > max || /[\0\r\n]/.test(value) || /^[-@]/.test(value.trim())) throw new Error('INVALID_TEXT')
  return value.trim()
}
export function integer(value, min, max) {
  if (typeof value !== 'number' && (typeof value !== 'string' || !/^\d+$/.test(value))) throw new Error('INVALID_NUMBER')
  const n = Number(value)
  if (!Number.isSafeInteger(n) || n < min || n > max) throw new Error('INVALID_NUMBER')
  return n
}
export function slot(value) {
  if (!SLOTS.includes(value)) throw new Error('INVALID_SLOT')
  return value
}
export const pairs = [
  ['dps', 'primaryDps'], ['ehp', 'TotalEHP'], ['life', 'Life'], ['es', 'EnergyShield'], ['spirit', 'SpiritUnreserved'], ['spiritTotal', 'Spirit'],
  ['physicalHit', 'PhysicalMaximumHitTaken'], ['fireHit', 'FireMaximumHitTaken'], ['coldHit', 'ColdMaximumHitTaken'], ['lightningHit', 'LightningMaximumHitTaken'], ['chaosHit', 'ChaosMaximumHitTaken'],
  ['fire', 'FireResist'], ['cold', 'ColdResist'], ['lightning', 'LightningResist'], ['chaos', 'ChaosResist'], ['str', 'Str'], ['dex', 'Dex'], ['int', 'Int'],
]

export function characterModel(summary, selectedSkill, selectedSkillId) {
  if (!summary) return null
  const stats = summary.coreStats || {}
  const values = Object.fromEntries(pairs.map(([name, key]) => [name, number(name === 'dps' ? summary.primaryDps : stats[key])]))
  const stamp = summary.versionStamp || {}
  const alerts = []
  if (values.spirit !== null && values.spirit < 0) alerts.push({ id: 'spirit', value: values.spirit, priority: 'blocking' })
  for (const id of ['fire', 'cold', 'lightning', 'chaos']) {
    const value = values[id]
    const max = stats[id[0].toUpperCase() + id.slice(1) + 'ResistMax']
    if (value === null) continue
    const floor = id === 'chaos' ? 0 : finite(max) ? max : 75
    if (value < floor || (id === 'chaos' && value === floor)) alerts.push({ id, value, floor, priority: value < floor ? 'gap' : 'neutral' })
  }
  if (!selectedSkill) alerts.push({ id: 'unconfirmedSkill', priority: 'review' })
  if (!stamp.gamePatch || stamp.patchMismatch || !stamp.treeVersion || !stamp.pob2Version) alerts.push({ id: 'unverifiedVersion', priority: 'review' })
  return { build: summary.build, values, alerts, primaryDpsKey: summary.primaryDpsKey || null, selectedSkill: selectedSkill || null, selectedSkillId: selectedSkillId || null, weaponSet: summary.weaponSetState?.activeWeaponSet ?? null, stamp }
}

export function compareModels(a, b, { mode='gear', setupMatched = false, gateA = false, gateB = false, requirementsA, requirementsB } = {}) {
  if (!a || !b) return { comparable: false, mode, reasons: ['NO_BASELINE'], metrics: {} }
  const shared = [], legal = []
  const fields = ['pob2Version', 'gamePatch', 'treeVersion']
  const sameSkill=Boolean(a.selectedSkill && b.selectedSkill && (a.selectedSkillId || b.selectedSkillId ? a.selectedSkillId && a.selectedSkillId===b.selectedSkillId : a.selectedSkill===b.selectedSkill))
  if (fields.some(key => !a.stamp?.[key] || a.stamp[key] !== b.stamp?.[key]) || a.stamp?.patchMismatch || b.stamp?.patchMismatch) shared.push('ENGINE_OR_RULES_MISMATCH')
  if (!setupMatched || a.weaponSet == null || b.weaponSet == null || mode==='gear' && a.weaponSet!==b.weaponSet) shared.push('SCENARIO_MISMATCH')
  if (mode==='gear' && !sameSkill) shared.push('GEAR_MAIN_SKILL_CHANGED')
  if (gateA || gateB) shared.push('UNMODELED_MECHANIC')
  const assess=(value,attributes)=>({ attributes:attributes===true?'met':attributes===false?'unmet':'unknown', spirit:finite(value)?(value>=0?'met':'unmet'):'unknown' })
  const readiness={before:assess(a.values.spirit,requirementsA),after:assess(b.values.spirit,requirementsB)}
  if (requirementsA !== true || requirementsB !== true) legal.push('ATTRIBUTES_NOT_VERIFIED')
  if ([readiness.before,readiness.after].some(value=>value.spirit!=='met')) legal.push('SPIRIT_NOT_VERIFIED')
  const damage = !sameSkill || !a.primaryDpsKey || a.primaryDpsKey !== b.primaryDpsKey ? ['DAMAGE_METRIC_UNCONFIRMED'] : []
  const availability = new Set(['spirit','spiritTotal','str','dex','int'])
  const metrics = {}
  for (const [key] of pairs) {
    const before = a.values[key], after = b.values[key]
    const reasons=[...shared,...(availability.has(key)?[]:legal),...(key==='dps'?damage:[])]
    const delta = !reasons.length && finite(before) && finite(after) ? after - before : null
    metrics[key] = { before, after, delta, reasons, percent: delta !== null && before > 0 && ['dps', 'ehp', 'life', 'es', 'physicalHit', 'fireHit', 'coldHit', 'lightningHit', 'chaosHit'].includes(key) ? 100 * delta / before : null }
  }
  const reasons=[...shared,...legal,...damage]
  const comparable = mode==='gear' ? reasons.length===0 && metrics.dps.delta!==null : Object.entries(metrics).some(([key,metric])=>!availability.has(key)&&metric.delta!==null)
  return { comparable, mode, reasons, readiness, metrics }
}

export function rankOutfit(comparison, floor) {
  const { reasons=[], readiness, metrics={} }=comparison
  const rankingReasons=reasons.filter(reason=>!['ATTRIBUTES_NOT_VERIFIED','SPIRIT_NOT_VERIFIED'].includes(reason))
  if (readiness?.after?.attributes!=='met') rankingReasons.push('OUTFIT_ATTRIBUTES_NOT_MET')
  if (readiness?.after?.spirit!=='met') rankingReasons.push('OUTFIT_SPIRIT_NOT_MET')
  let deficitGain=0
  for (const key of ['fire','cold','lightning','chaos']) {
    const {before,after}=metrics[key]||{}
    const cap=key==='chaos'?0:75
    const threshold=key!=='chaos'&&floor!==undefined?floor:Math.min(cap,before)
    if (!finite(before)||!finite(after)||!finite(threshold)) rankingReasons.push('OUTFIT_RESISTANCE_NOT_VERIFIED')
    else if (after<threshold) rankingReasons.push('OUTFIT_RESISTANCE_BELOW_FLOOR')
    else deficitGain+=Math.max(0,cap-before)-Math.max(0,cap-after)
  }
  const settled=['attributes','spirit'].filter(key=>readiness?.before?.[key]==='unmet'&&readiness.after[key]==='met').length
  const baselineVerified=['attributes','spirit'].every(key=>['met','unmet'].includes(readiness?.before?.[key]))
  if (metrics.dps?.delta==null && (!settled || !baselineVerified)) rankingReasons.push('OUTFIT_GAIN_NOT_VERIFIED')
  const relative=(key)=>metrics[key]?.percent??0
  const score=rankingReasons.length ? null : Math.max(-300,Math.min(300,relative('dps')+relative('ehp')/2))+deficitGain+40*settled
  return { ...comparison, eligible:rankingReasons.length===0, rankingReasons:[...new Set(rankingReasons)], score }
}

const currencyMap = { d: 'divine', div: 'divine', divine: 'divine', ex: 'exalted', exalted: 'exalted', c: 'chaos', chaos: 'chaos' }
const currencyOf = (value) => {
  const key = String(value).toLowerCase()
  return Object.hasOwn(currencyMap, key) ? currencyMap[key] : null
}
export function parseBudget(value) {
  const match = /^\s*(\d{1,8}(?:\.\d{1,4})?)\s*(d|div|divine|ex|exalted|c|chaos)\s*$/i.exec(String(value ?? ''))
  if (!match || Number(match[1]) <= 0) throw new Error('INVALID_BUDGET')
  return { amount: Number(match[1]), currency: currencyOf(match[2]) }
}

export function officialMarketUrl(value, league) {
  try {
    const url = new URL(value)
    const parts = url.pathname.split('/')
    if (url.origin !== 'https://poe.game.qq.com' || url.username || url.password || url.hash || url.search || parts.length !== 6 || parts[1] !== 'trade2' || parts[2] !== 'search' || parts[3] !== 'poe2' || !league || decodeURIComponent(parts[4]) !== league || !/^[A-Za-z0-9_-]{5,8192}$/.test(parts[5])) return null
    return url.href
  } catch { return null }
}

const tradeMarkup = /\[([^\]|]+)\|([^\]]+)\]|\[([^\]]+)\]/g
const stripTradeMarkup = (value) => String(value ?? '').replace(tradeMarkup, (_, label, display, plain) => display ?? plain)
const cleanTradeLine = (value) => stripTradeMarkup(value).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim()
const tradeRarities = new Set(['NORMAL', 'MAGIC', 'RARE', 'UNIQUE', 'RELIC'])
const tradeJewelBases = new Set(['Diamond', 'Emerald', 'Ruby', 'Sapphire'])
const baseSkillLines = new Set(['Grants Skill: Parry', 'Grants Skill: Raise Shield', 'Grants Skill: Spear Throw'])

function tradeModDescriptions(array, defaultDomain) {
  const out = []
  if (!Array.isArray(array)) return out
  for (const entry of array.slice(0, 64)) {
    const source = typeof entry === 'string' ? [[defaultDomain, entry]]
      : entry && typeof entry === 'object' ? [[
        entry.flags && typeof entry.flags === 'object'
          ? entry.flags.desecrated ? 'desecrated' : entry.flags.fractured ? 'fractured' : entry.flags.mutated ? 'mutated' : (typeof entry.domain === 'string' ? entry.domain : defaultDomain)
          : (typeof entry.domain === 'string' ? entry.domain : defaultDomain),
        typeof entry.description === 'string' ? entry.description : '',
      ]] : []
    for (const [domain, description] of source) {
      for (const part of description.split(/\r?\n/)) {
        const text = cleanTradeLine(part)
        if (text && text.length <= 4096) out.push([domain, text])
      }
    }
  }
  return out
}

function tradeSocketedRunes(item) {
  const sockets = Array.isArray(item.sockets) ? item.sockets.slice(0, 64) : []
  const positions = new Map()
  sockets.forEach((socket, index) => {
    if (socket && typeof socket === 'object' && (socket.type === 'rune' || socket.type === 'augment' || socket.type == null)) positions.set(index, positions.size)
  })
  const baseCount = positions.size
  const socketed = Array.isArray(item.socketedItems) ? item.socketedItems.slice(0, 64) : []
  if (!socketed.length) return { count: baseCount, names: [] }
  const indexed = []
  let maxPos = baseCount - 1
  for (const socketItem of socketed) {
    if (!socketItem || typeof socketItem !== 'object' || socketItem.frameTypeId === 'Gem' || socketItem.frameType === 4) continue
    const name = cleanTradeLine(socketItem.baseType || socketItem.typeLine || socketItem.name)
    if (!name || name.length > 500 || tradeJewelBases.has(name)) continue
    const socket = socketItem.socket
    if (Number.isSafeInteger(socket) && socket >= 0) {
      const position = positions.has(socket) ? positions.get(socket) : socket
      maxPos = Math.max(maxPos, position)
      indexed.push([position, name])
    } else indexed.push([null, name])
  }
  if (!indexed.length) return { count: baseCount, names: [] }
  const count = Math.max(baseCount, maxPos + 1, indexed.length)
  if (count > 64) return { count: baseCount, names: [] }
  const names = Array(count).fill(null)
  for (const [position, name] of indexed) {
    if (position !== null && position >= 0 && position < count && names[position] === null) names[position] = name
  }
  let next = 0
  for (const [position, name] of indexed) {
    if (position !== null && position >= 0 && position < count) continue
    while (next < count && names[next] !== null) next++
    if (next < count) { names[next] = name; next++ }
  }
  return { count, names }
}

export function tradeItemText(item, baseName) {
  if (!item || typeof item !== 'object' || Array.isArray(item)) return null
  let rarity = typeof item.rarity === 'string' ? item.rarity.trim().toUpperCase() : ''
  if (item.isRelic === true || item.frameType === 9) rarity = 'RELIC'
  if (!tradeRarities.has(rarity)) return null
  const name = cleanTradeLine(item.name)
  const typeLine = cleanTradeLine(item.typeLine || item.baseType)
  const localizedBase = cleanTradeLine(item.baseType || item.typeLine)
  const canonicalBase = cleanTradeLine(baseName)
  const highRarity = rarity === 'RARE' || rarity === 'UNIQUE' || rarity === 'RELIC'
  if (highRarity && !canonicalBase && /[^\x00-\x7F]/.test(localizedBase)) return null
  const baseType = highRarity ? canonicalBase || localizedBase : localizedBase
  if ((!typeLine && !baseType) || [name, typeLine, localizedBase, canonicalBase].some(value => value.length > 500)) return null
  const lines = [`Rarity: ${rarity}`]
  if (rarity === 'RARE' || rarity === 'UNIQUE' || rarity === 'RELIC') lines.push(name || typeLine || baseType, baseType || typeLine)
  else lines.push(baseType || typeLine || name)
  for (const property of (Array.isArray(item.properties) ? item.properties : []).slice(0, 64)) {
    if (!property || typeof property !== 'object') continue
    const propertyName = cleanTradeLine(property.name)
    const values = Array.isArray(property.values) ? property.values : []
    if (!values.length || (property.type !== 6 && !/^(?:quality|品质)$/i.test(propertyName)) || propertyName.includes('(')) continue
    const match = /\d+/.exec(String(values[0]?.[0] ?? ''))
    if (match) lines.push(`Quality: ${Number.parseInt(match[0], 10)}`)
  }
  const runes = tradeSocketedRunes(item)
  if (runes.count > 0) {
    lines.push(`Sockets: ${Array(runes.count).fill('S').join(' ')}`)
    for (const rune of runes.names) if (rune) lines.push(`Rune: ${rune}`)
  }
  for (const requirement of (Array.isArray(item.requirements) ? item.requirements : []).slice(0, 64)) {
    if (!requirement || typeof requirement !== 'object') continue
    const requirementName = cleanTradeLine(requirement.name)
    const values = Array.isArray(requirement.values) ? requirement.values : []
    if (!values.length || !/^(?:level|等级)$/i.test(requirementName)) continue
    const match = /\d+/.exec(String(values[0]?.[0] ?? ''))
    if (match) lines.push(`LevelReq: ${Number.parseInt(match[0], 10)}`)
  }
  if (Number.isSafeInteger(item.ilvl) && item.ilvl >= 0 && item.ilvl <= 1000) lines.push(`Item Level: ${item.ilvl}`)
  const header = []
  for (const [domain, text] of tradeModDescriptions(item.enchantMods, 'enchant')) header.push(`{enchant}${text}`)
  for (const [domain, text] of tradeModDescriptions(item.runeMods, 'rune')) header.push(`{rune}${text}`)
  for (const [domain, text] of tradeModDescriptions(item.implicitMods, 'implicit')) header.push(`{implicit}${text}`)
  for (const skill of (Array.isArray(item.grantedSkills) ? item.grantedSkills : []).slice(0, 64)) {
    if (!skill || typeof skill !== 'object' || !Array.isArray(skill.values) || !Array.isArray(skill.values[0]) || skill.values[0][0] == null) continue
    const skillName = cleanTradeLine(skill.name || 'Grants Skill').replace(/:$/, '')
    const value = cleanTradeLine(String(skill.values[0][0]))
    if (skillName.length > 500 || value.length > 500) continue
    const granted = `${skillName}: ${value}`
    if (!baseSkillLines.has(granted)) header.push(`{implicit}${granted}`)
  }
  const explicit = []
  const prefixes = { fractured: '{fractured}', desecrated: '{desecrated}', crafted: '{crafted}', mutated: '{mutated}' }
  for (const [key, defaultDomain] of [['fracturedMods', 'fractured'], ['explicitMods', 'explicit'], ['desecratedMods', 'desecrated'], ['craftedMods', 'crafted'], ['mutatedMods', 'mutated']]) {
    for (const [domain, text] of tradeModDescriptions(item[key], defaultDomain)) {
      const entry = `${prefixes[domain] || ''}${text}`
      if (!explicit.includes(entry)) explicit.push(entry)
    }
  }
  lines.push(`Implicits: ${header.length}`, ...header, ...explicit)
  if (item.doubleCorrupted) lines.push('Twice Corrupted')
  else if (item.corrupted) lines.push('Corrupted')
  if (item.sanctified) lines.push('Sanctified')
  if (item.duplicated) lines.push('Mirrored')
  const result = `${lines.join('\n')}\n`
  if (Buffer.byteLength(result, 'utf8') > 65536) return null
  return result
}

function itemCopy(value, encoded = false) {
  if (typeof value !== 'string' || value.length > 87000 || value.includes('\0')) return null
  const source = encoded && /^[A-Za-z0-9+/]+=*$/.test(value) ? Buffer.from(value, 'base64').toString('utf8') : value
  if (Buffer.byteLength(source,'utf8') > 65536 || /[\0\uFFFD]/.test(source) || !/^(?:Item Class|Rarity|物品类别|物品種類|稀有度)\s*[:：]/im.test(source) || !/^-{4,}\r?$/m.test(source)) return null
  return source
}

function tradeTextCopy(value) {
  if (typeof value !== 'string' || Buffer.byteLength(value,'utf8') > 65536 || /[\0\uFFFD]/.test(value)) return null
  const lines = value.split(/\r?\n/)
  if (!/^Rarity: (?:NORMAL|MAGIC|RARE|UNIQUE|RELIC)$/.test(lines[0] || '')) return null
  if (!lines.some(line => /^Implicits: \d+$/.test(line))) return null
  return value
}

export function marketSnapshot(raw, { queriedAt, equipmentSlot, expectedLeague, baseNames } = {}) {
  if (raw?.realm !== 'cn' || !raw.league || (expectedLeague && raw.league !== expectedLeague) || raw.queryPayload?.query?.status?.option !== 'securable') {
    return { data: [], search: null, warnings: ['CN_SCOPE_NOT_VERIFIED'], league: null, queriedAt }
  }
  const searchUrl = officialMarketUrl(raw.searchUrl, raw.league) || officialMarketUrl(raw.tradeUrl, raw.league)
  const search = searchUrl ? { kind: 'search', url: searchUrl, checkedAt: queriedAt } : null
  const live = raw.tier === 'L1' && raw.authTier === 'auth' && !raw.authFallback && !(Number(raw.httpStatus) >= 400)
  const ids = new Set()
  const entries = []
  const details = new Map((Array.isArray(raw.rawEntries) ? raw.rawEntries : []).filter(entry=>entry?.id).map(entry=>[entry.id,entry]))
  if (live && search) for (const listing of Array.isArray(raw.listings) ? raw.listings : []) {
    if (!listing || typeof listing !== 'object') continue
    const id = typeof listing.id === 'string' && /^[a-z\d_-]{3,120}$/i.test(listing.id) ? listing.id : null
    if (!id || ids.has(id)) continue
    const exact = details.get(id)
    const amount = listing.priceAmount, currency = currencyOf(listing.priceCurrency)
    if (!finite(amount) || amount <= 0 || !currency) continue
    ids.add(id)
    const name = [listing.name, listing.baseType].find(v => typeof v === 'string' && v.trim())?.slice(0,180) || null
    const baseKey = typeof exact?.item?.baseType === 'string' ? exact.item.baseType.trim() : ''
    const baseName = baseNames instanceof Map ? baseNames.get(baseKey) : typeof baseNames === 'object' ? baseNames?.[baseKey] : null
    const itemText = itemCopy(listing.itemText) || itemCopy(exact?.item?.extended?.text, true) || tradeTextCopy(tradeItemText(exact?.item, baseName))
    entries.push({ id, name, mods: (Array.isArray(listing.mods) ? listing.mods : []).filter(val => typeof val === 'string').slice(0, 30), price: { amount, currency }, marketLink: search, equipmentSlot, itemText })
  }
  return { data: entries, search, league: raw.league, queriedAt, warnings: live ? (entries.length ? [] : ['NO_ACTIONABLE_LISTINGS']) : ['CN_LIVE_UNAVAILABLE'], live }
}

export function normalizeCraft(raw, { mode, hasItem, manualCost, now = Date.now() } = {}) {
  const validManualPrice = manualCost?.realm === 'cn' && manualCost.currency === 'exalted' && finite(manualCost.amount) && manualCost.amount > 0 && finite(manualCost.checkedAt) && manualCost.checkedAt <= now && now - manualCost.checkedAt <= 1800000
  const routes=Array.isArray(raw.routes)?raw.routes:[]
  const recommended=routes.find(route=>route.profileId===raw.recommendedProfile)
  const complete=hasItem===true&&raw.feasible===true&&recommended?.converged===true&&recommended.playbookComplete===true&&recommended.expectedClicks===0&&Array.isArray(recommended.policySteps)&&recommended.policySteps.length===0
  const action=recommended?.policySteps?.[0]?.action
  const decision=raw.feasible!==true?'blocked':complete?'targetMet':typeof action!=='string'?'needsReview':/^restart\b/i.test(action)?'restartBase':'continueStep'
  return {
    mode, hasItem, base: raw.baseType, ilvl: raw.ilvl, patch: raw.patch,
    feasible: raw.feasible === true, decision, recommended:recommended?.profileId,
    reason: raw.infeasibleReason || null, targets: raw.mustHaveTargets || [], alternatives: raw.flexibleGoalsSummary || null,
    warnings: ['CRAFT_SOLVER_COST_NOT_CN_VERIFIED', ...(raw.warnings || [])],
    manualCost: validManualPrice ? { ...manualCost, source: 'user' } : null,
    routes: routes.map(route => ({
      id: route.profileId, label: route.profileLabel, weight: route.weightConfidence,
      playbookComplete: route.playbookComplete === true, converged: route.converged === true,
      estimatedClicks: number(route.expectedClicks), estimatedRestarts: number(route.expectedRestarts),
      routeSuccessChance: null, chanceWithinBudget: null, expectedCost: null, costQuantiles: null,
      estimateReasons: ['CRAFT_ROUTE_PROBABILITY_UNAVAILABLE','CRAFT_CN_COST_UNAVAILABLE'],
      solverCost: { source: raw.cxSource || 'solver', realm: 'unverified', currency: 'exalted', expected: number(route.expectedCostEx), p50: number(route.p50CostEx), p80: number(route.p80CostEx), p95: number(route.p95CostEx) },
      steps: (route.policySteps || []).map(step => ({ order: step.stepIndex, stage: step.stage, action: step.action, goal: step.goal, materials: step.omens || [], reason: step.reason || step.rationale, hitChance: finite(step.hitProbability) && step.hitProbability >= 0 && step.hitProbability <= 1 ? step.hitProbability : null, onMiss: step.onMiss, branches: step.missBranches, irreversible: true, weight: step.weightConfidence })),
      risks: [...(route.riskSummary || []), ...(route.gateNotes || [])],
    })),
  }
}
