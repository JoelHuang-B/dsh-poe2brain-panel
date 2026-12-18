import { tmpdir } from 'node:os'
import { mkdtemp, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import assert from 'node:assert/strict'
import { createPobRunner } from '../runtime.js'
import { createOperations, withInputFile } from '../operations.js'
import { createActions } from '../actions.js'

const runtimeDir=await mkdtemp(join(tmpdir(),'poe2-craft-state-'))
const listen=createServer()
await new Promise((done,fail)=>{listen.once('error',fail);listen.listen(0,'127.0.0.1',done)})
const port=listen.address().port
await new Promise(done=>listen.close(done))
const runner=createPobRunner({binary:resolve('pob4agents/app/pob2.exe'),runtimeDir,engineDir:resolve(process.env.LOCALAPPDATA,'pob4agents2','engine'),port})
await runner.validateIsolation(resolve(process.env.LOCALAPPDATA,'pob4agents2'))
const item=(rarity, mod, base='Stellar Amulet')=>['Item Class: Amulets',`Rarity: ${rarity}`,base,'--------','Requires Level 60','--------','Item Level: 82','--------','+15 to Spirit (implicit)',...(mod?['--------',mod]:[])].join('\n')
const want='increased maximum Life'
const jobs=createOperations({actions:createActions({pob:runner})})
const action=async (name,input)=>{
  const ended=await jobs.wait(jobs.start(name,input).id)
  assert.equal(ended.status,'completed',ended.error)
  return ended.result.data
}
try {
  for (const [tag,mod,desired] of [['hit','8% increased maximum Life',[want]],['miss','+24 to maximum Mana',[want]],['six-prefixes','+24 to maximum Mana',[want,'+ to maximum Life','+ to maximum Mana','+ to maximum Energy Shield','% increased Energy Shield','% increased Armour']],['bad-target','+24 to maximum Mana',['local added physical damage']]]) {
    const gear=item('Magic',mod)
    const read=await runner.inspect(gear)
    try {
      const data=await withInputFile(gear,file=>runner.run(['craft','next-v2','--file',file,...desired.flatMap(goal=>['--want',goal])]))
      console.log(JSON.stringify({tag,inspected:{rarity:read.rarity,base:read.baseType,ilvl:read.ilvl,mods:read.prefixes?.map(p=>({id:p.modId,side:p.affixSide,raw:p.rawText}))},recommended:data.recommendedProfile,verdict:data.verdict,feasible:data.feasible,infeasibleReason:data.infeasibleReason,goals:data.mustHaveTargets,routes:(data.routes||[]).slice(0,3).map(r=>({id:r.profileId,clicks:r.expectedClicks,complete:r.playbookComplete,steps:(r.policySteps||[]).slice(0,1).map(s=>({action:s.action,stage:s.stage})),notes:r.gateNotes})), warnings:data.warnings}))
    } catch (error) { console.log(JSON.stringify({tag,code:error.code||'CLI_UNAVAILABLE'})) }
  }
  const start=await action('planCraft',{mode:'guided',base:'Stellar Amulet',ilvl:82,wants:want,budget:'1D'})
  const hit=await action('continueCraft',{planId:start.id,item:item('Magic','8% increased maximum Life')})
  const missed=item('Magic','+24 to maximum Mana')
  const miss=await action('continueCraft',{planId:start.id,item:missed})
  const unchanged=await action('continueCraft',{planId:miss.id,item:missed})
  const stop=await action('continueCraft',{planId:unchanged.id,item:missed,spent:'1D'})
  const stillStopped=await action('continueCraft',{planId:stop.id,item:missed})
  const blocked=await action('planCraft',{mode:'endgame',item:missed,wants:'local added physical damage'})
  assert.equal(hit.decision,'targetMet')
  assert.ok(hit.routes.every(route=>route.steps.length===0))
  assert.equal(miss.decision,'continueStep')
  assert.ok(miss.routes.some(route=>route.steps[0]?.action==='Restart (Fresh Base)'))
  assert.equal(unchanged.decision,'unchanged')
  assert.equal(stop.decision,'stopBudget')
  assert.equal(stop.remaining,0)
  assert.equal(stillStopped.decision,'stopBudget')
  assert.equal(stillStopped.spent.amount,1)
  assert.equal(blocked.decision,'blocked')
  assert.equal(blocked.reason,'POE2-UNKNOWN-TARGET')
  for(const route of miss.routes) for(const k of ['routeSuccessChance','chanceWithinBudget','expectedCost','costQuantiles']) assert.equal(route[k],null)
  console.log('90% Product decisions passed: hit, missed with alternatives, unchanged, stop-loss and rejected target')
} finally {
  await jobs.close()
  await rm(runtimeDir,{recursive:true,force:true})
}
