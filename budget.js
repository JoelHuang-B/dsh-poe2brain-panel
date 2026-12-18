import { finite, parseBudget, slot } from './model.js'

const FRESH_MS = 20 * 60 * 1000
const fresh = (at, now) => finite(at) && at <= now && now - at <= FRESH_MS
function convert(amount, from, to, quote, context) {
  if (!finite(amount) || amount <= 0) return null
  if (from === to) return amount
  if (!quote || quote.realm !== 'cn' || quote.league !== context.league || !fresh(quote.checkedAt, context.now)) return null
  const exPer = (currency) => currency === 'exalted' ? 1 : quote.exPer?.[currency]
  const left = exPer(from), right = exPer(to)
  return left > 0 && right > 0 && finite(left) && finite(right) ? amount * left / right : null
}

/** Evaluate whole outfits from a bounded, stratified pool. A budget is never inferred from a mean craft cost. */
export async function planBudget({ budget: value, candidates, quote, league, now = Date.now(), evaluate, signal, maximum = 24, onEvaluate }) {
  const budget = parseBudget(value)
  const context = { league, now }
  if (!league) throw new Error('CN_LEAGUE_REQUIRED')
  const rows = []
  for (const entry of candidates.slice(0, 34)) {
    slot(entry.equipmentSlot)
    if (!entry.itemText || entry.realm !== 'cn' || entry.league !== league) continue
    const buy = entry.kind === 'buy'
    if (buy && (!entry.marketLink || !fresh(entry.queriedAt, now))) continue
    const price = buy ? convert(entry.price?.amount, entry.price?.currency, budget.currency, quote, context) : null
    // A craft estimate cannot be added to the known buy subtotal. Track a separate reserve and certainty.
    const reserve = !buy && fresh(entry.reserve?.checkedAt, now) ? convert(entry.reserve.amount, entry.reserve.currency, budget.currency, quote, context) : null
    if ((price ?? 0) > budget.amount || (reserve ?? 0) > budget.amount) continue
    rows.push({ entry, price, reserve, buy })
  }
  const limit=Math.max(1,Math.min(60,Math.floor(maximum)||24))
  onEvaluate?.(0,limit)
  const seen=new Set(), assessed=[]
  function candidate(items) {
    const known=items.reduce((sum,row)=>sum+(row.price??0),0), reserve=items.reduce((sum,row)=>sum+(row.reserve??0),0)
    const listingIds=items.flatMap(row=>row.entry.listingId?[row.entry.listingId]:[])
    if (known+reserve>budget.amount+1e-9 || new Set(items.map(row=>row.entry.equipmentSlot)).size!==items.length || new Set(listingIds).size!==listingIds.length) return null
    return { rows:items, known, reserve, uncertain:items.some(row=>row.price===null), crafts:items.filter(row=>!row.buy).length, key:JSON.stringify(items.map(row=>row.entry.id).sort()) }
  }
  async function assess(set) {
    if (!set || seen.has(set.key) || assessed.length>=limit) return
    signal?.throwIfAborted()
    seen.add(set.key)
    let result
    try { result=await evaluate(set.rows.map(row=>row.entry),signal) }
    catch(error) { signal?.throwIfAborted(); result={comparable:false,reasons:[error?.code||'OUTFIT_NOT_SIMULATED'],metrics:{}} }
    const eligible=result.eligible ?? result.comparable===true
    assessed.push({ ...set,result, eligible, score:eligible&&finite(result.score)?result.score:null })
    onEvaluate?.(assessed.length,limit)
  }
  // Round-robin across slots, preserving the provider order within each slot. Singles never lose to the size of a set.
  const order=new Map()
  for(const row of rows) {
    const group=order.get(row.entry.equipmentSlot)||[]
    group.push(row)
    order.set(row.entry.equipmentSlot,group)
  }
  const counts=[...order.values()].map(group=>group.length)
  const pool=Array.from({length:Math.max(0,...counts)},(_,i)=>[...order.values()].map(group=>group[i]).filter(Boolean)).flat()
  const singleCount=Math.min(pool.length,Math.max(Math.min(order.size,limit),Math.floor(limit*0.6)))
  for (const row of pool.slice(0,singleCount)) await assess(candidate([row]))
  const ranking=(a,b)=>Number(b.eligible)-Number(a.eligible)||Number(a.uncertain)-Number(b.uncertain)||(b.score??-Infinity)-(a.score??-Infinity)||a.known+a.reserve-b.known-b.reserve||a.rows.length-b.rows.length
  const testedSingles=[...assessed].sort(ranking)
  const comboPool=[...new Set([...testedSingles.slice(0,6).flatMap(row=>row.rows),...pool.slice(0,8)])]
  const pairs=comboPool.flatMap((left,i)=>comboPool.slice(i+1).map(right=>candidate([left,right]))).filter(Boolean)
  // Keep a slot-diverse set of pairs, including some whose singles are weak but complement one another.
  const pairBuckets=new Map()
  for(const pair of pairs) {
    const key=pair.rows.map(row=>row.entry.equipmentSlot).sort().join('|')
    const bucket=pairBuckets.get(key)||[]
    bucket.push(pair)
    pairBuckets.set(key,bucket)
  }
  const buckets=[...pairBuckets.values()]
  const pairOrder=Array.from({length:Math.max(0,...buckets.map(bucket=>bucket.length))},(_,i)=>buckets.map(bucket=>bucket[i]).filter(Boolean)).flat()
  const pairLimit=Math.max(1,Math.ceil((limit-singleCount)*0.65))
  for(const set of pairOrder.slice(0,pairLimit)) await assess(set)
  for(let count=3;count<=Math.min(order.size,6)&&assessed.length<limit;count++) {
    const seeds=assessed.filter(set=>set.rows.length===count-1).sort(ranking).slice(0,2)
    const siblings=seeds.map(seed=>comboPool.map(row=>candidate([...seed.rows,row])).filter(Boolean))
    const available=limit-assessed.length
    const sizeBudget=count===Math.min(order.size,6)?available:Math.min(available,3)
    for(let i=0,start=assessed.length;i<comboPool.length&&assessed.length-start<sizeBudget;i++) {
      for(const sets of siblings) {
        if(assessed.length-start>=sizeBudget) break
        await assess(sets[i])
      }
    }
  }
  for(const set of pairOrder) await assess(set)
  const usable=assessed.filter(row=>row.eligible&&row.score>0).sort(ranking)
  const buy=usable.find(row=>!row.crafts), mixed=usable.find(row=>row.crafts&&row.crafts<row.rows.length), staged=usable.find(row=>!row.crafts&&!row.uncertain&&row.known<=budget.amount*0.75)
  const display=(kind,set)=>{
    const reservesKnown=set.rows.filter(row=>!row.buy).every(row=>row.reserve!==null)
    const buyPricesKnown=set.rows.filter(row=>row.buy).every(row=>row.price!==null)
    return {kind,budgetFit:set.uncertain?'uncertain':'within',knownCost:set.known,craftReserve:reservesKnown?set.reserve:null,remaining:!set.uncertain?Math.max(0,budget.amount-set.known):null,remainingAfterReserve:set.crafts&&buyPricesKnown&&reservesKnown?Math.max(0,budget.amount-set.known-set.reserve):null,result:set.result,actions:[...set.rows].sort((a,b)=>Number(b.buy)-Number(a.buy)).map(({entry,price,reserve})=>({id:entry.id,kind:entry.kind,slot:entry.equipmentSlot,name:entry.name,price:entry.price,normalizedPrice:price,normalizedReserve:reserve,marketLink:entry.marketLink,craft:entry.craft}))}
  }
  const plans=[['buy',buy],['mixed',mixed],['staged',staged]].flatMap(([kind,set])=>set?[display(kind,set)]:[])
  const winner=usable.find(row=>!row.uncertain&&!row.crafts)
  const recommendation=winner?display('buy',winner):{ kind:'keep', budgetFit:'within', knownCost:0, remaining:budget.amount, actions:[] }
  const bestSingle=usable.find(row=>row.rows.length===1&&!row.uncertain&&!row.crafts)
  const bestCombination=usable.find(row=>row.rows.length>1&&!row.uncertain&&!row.crafts)
  const rejectedReasons=[...new Set(assessed.filter(row=>!row.eligible).flatMap(row=>row.result.rankingReasons||row.result.reasons||[]))]
  return {budget,league,plans,recommendation,bestSingle:bestSingle?display('buy',bestSingle):null,bestCombination:bestCombination?display('buy',bestCombination):null,evaluated:assessed.length,bounded:true,warnings:['PORTFOLIO_NOT_ENTIRE_MARKET',...(!assessed.length?['NO_RESCORABLE_OFFERS']:[]),...rejectedReasons,...(plans.some(plan=>plan.budgetFit==='uncertain')?['UNKNOWN_CONVERSION_OR_CRAFT_COST']:[])]}
}
