import test from 'node:test'
import assert from 'node:assert/strict'
import { Readable } from 'node:stream'
import { readFileSync } from 'node:fs'
import { API, apply, deferredTool, routeHandler } from '../index.js'
import { createOperations } from '../operations.js'
import { characterModel, compareModels, marketSnapshot, normalizeCraft, officialMarketUrl, parseBudget, tradeItemText } from '../model.js'
import { planBudget } from '../budget.js'
import { requirementReadback } from '../drafts.js'
import { createVersionChecker } from '../updater.js'
import { createActions } from '../actions.js'
import { transplantSupportIdentity } from '../runtime.js'

const now = 1700100000000
const league = 'CN Test League'
const url = `https://poe.game.qq.com/trade2/search/poe2/${encodeURIComponent(league)}/1234AbcD5`
const item = 'Item Class: Amulets\nRarity: Rare\nTest\nStellar Amulet\n--------\nItem Level: 82\n--------\n+35 to maximum Life'
const offer = (id, equipmentSlot, price, currency='divine') => ({id,equipmentSlot,name:id,price:{amount:price,currency},kind:'buy',itemText:item,marketLink:{kind:'search',url},realm:'cn',league,queriedAt:now})

test('support transplant retains non-identity XML verbatim and refuses an ambiguous or unverified socket', () => {
  const old='<Gem level="1" quality="13" skillId="A" gemId="old" nameSpec="A" variantId="old-variant" enabled="true"/>'
  const bridge='<Gem level="42" skillId="B" gemId="new" nameSpec="B &amp; test" enabled="false"/>'
  const build=(gem,items='old-items')=>`<?xml version="1.0"?><PathOfBuilding2><Items>${items}</Items><Skills activeSkillSet="2"><SkillSet id="1"><Skill>${old}</Skill></SkillSet><SkillSet id="2"><Skill>${old}${gem}</Skill></SkillSet></Skills></PathOfBuilding2>`
  const selected={group:1,index:2,priorSkillId:'A'}
  assert.equal(transplantSupportIdentity(build(old),build(bridge,'bridge-rewritten'),selected),build('<Gem level="1" quality="13" enabled="true" gemId="new" skillId="B" nameSpec="B &amp; test"/>'))
  assert.throws(()=>transplantSupportIdentity(build(old),build(bridge),{...selected,index:1}),/SUPPORT_XML_NOT_VERIFIED/)
  assert.throws(()=>transplantSupportIdentity(build(old),build(bridge).replace('<Items>','<Items x="1" x="2">'),selected),/SUPPORT_XML_NOT_VERIFIED/)
  assert.throws(()=>transplantSupportIdentity(build(old),'<!DOCTYPE x>'+build(bridge),selected),/SUPPORT_XML_NOT_VERIFIED/)
})

test('international reference reads only a public character and never loads a PoB slot', async () => {
  const argv=[]
  const actions=createActions({pob:{},brain:async args=>{argv.push(args);return {character:'Public',class_name:'Ranger',level:71,pob_code:'eJpublic',account:'not projected'}}})
  const supplied='https://poe.ninja/poe2/builds/test/character/PublicAccount/Public'
  const out=await actions.ninjaReference({kind:'character',query:supplied},{clock:()=>now})
  assert.deepEqual(argv[0],['--realm','international','ninja','character',supplied,'--full'])
  assert.equal(out.provenance.realm,'international')
  assert.equal(out.data.code,'eJpublic')
  assert.doesNotMatch(JSON.stringify(out),/not projected/)
  await assert.rejects(actions.ninjaReference({kind:'character',query:supplied.replace('poe.ninja','pobb.in')},{clock:()=>now}),/INVALID_NINJA_CHARACTER_URL/)
  assert.equal(argv.length,1)
  await actions.ninjaReference({kind:'sync'},{clock:()=>now})
  assert.deepEqual(argv[1],['--realm','international','ninja','sync','--no-force'])
  const found=await actions.ninjaReference({kind:'search',query:'Ice Shot',filter:{kind:'Monk',ascendancy:'Acolyte of Chayula',unique:'The Adorned',preset:'zoom_mapper',sort:'ehp',limit:'8'}},{clock:()=>now})
  assert.equal(found.provenance.realm,'international')
  assert.deepEqual(argv[2],['--realm','international','ninja','search','--skill','Ice Shot','--class','Monk','--ascendancy','Acolyte of Chayula','--unique','The Adorned','--preset','zoom_mapper','--sort','ehp','--limit','8'])
  await assert.rejects(actions.ninjaReference({kind:'search',filter:{preset:'--refresh-live'}},{clock:()=>now}),/INVALID_NINJA_FILTER/)
  assert.equal(argv.length,3)
})

test('CN auction output accepts verified scoped searches, never constructs a direct link or exposes seller', () => {
  const raw = { realm:'cn',league,tier:'L1',authTier:'auth',searchUrl:url,queryPayload:{query:{status:{option:'securable'}}},listings:[{id:'item1',name:'Test',priceAmount:3,priceCurrency:'divine',accountKey:'must not appear'}, {id:'item2',priceAmount:9,priceCurrency:'constructor'}, {id:'item3',priceAmount:9,priceCurrency:'exalted',itemText:'invalid'}, {id:'item1',priceAmount:5,priceCurrency:'divine'}],rawEntries:[{id:'item1',item:{extended:{text:Buffer.from(item).toString('base64')}}}] }
  const snapshot = marketSnapshot(raw,{expectedLeague:league,queriedAt:now,equipmentSlot:'Amulet'})
  assert.deepEqual(snapshot.data.map(x=>[x.id,x.itemText,x.marketLink.kind]),[['item1',item,'search'],['item3',null,'search']])
  assert.doesNotMatch(JSON.stringify(snapshot),/must not appear/)
  assert.equal(marketSnapshot({...raw,realm:'intl'}).data.length,0)
  assert.equal(marketSnapshot({...raw,authFallback:'guest'}).data.length,0)
  assert.equal(marketSnapshot(raw,{expectedLeague:'Wrong League'}).search,null)
  assert.equal(marketSnapshot({...raw,queryPayload:{query:{status:{option:'online'}}}}).data.length,0)
  for(const bad of [url.replace('poe.game.qq.com','qq.com.evil.test'),url+'/listing1',url+'?redirect=https://other.test',url+'#id',url.replace('https://','https://user@')]) assert.equal(officialMarketUrl(bad,league),null)
})

test('CN trade raw items synthesize PoB2 text with canonical English bases for rare and unique items', () => {
  const magic = { rarity:'Magic', name:'闪闪发亮的 威胁之 琥珀项链', typeLine:'闪闪发亮的 威胁之 琥珀项链', baseType:'琥珀项链', ilvl:77, implicitMods:[{ description:'+11 力量' }], explicitMods:[{ description:'暴击率提高 14%' }] }
  const magicText = tradeItemText(magic)
  assert.match(magicText, /^Rarity: MAGIC\n琥珀项链\n/m)
  const rare = { rarity:'Rare', name:'魔域 礼器', typeLine:'魔域 礼器 翠玉项链', baseType:'翠玉项链', ilvl:82, explicitMods:[{ description:'+35 最大生命' }] }
  assert.equal(tradeItemText(rare), null)
  const rareText = tradeItemText(rare, 'Jade Amulet')
  assert.match(rareText, /^Rarity: RARE\n魔域 礼器\nJade Amulet\n/m)
  assert.match(rareText, /\+35 最大生命/)
  const unique = { rarity:'Unique', name:'拉兹瓦的灵石', baseType:'海玉项链', ilvl:80, explicitMods:[] }
  assert.equal(tradeItemText(unique), null)
  assert.match(tradeItemText(unique, 'Lapis Amulet'), /^Rarity: UNIQUE\n拉兹瓦的灵石\nLapis Amulet\n/m)
})

test('itemCopy keeps the separator contract for untrusted text while synthesized trade text is accepted internally', () => {
  const plain = 'Rarity: RARE\nTest\nJade Amulet\nImplicits: 0\n'
  const raw = { realm:'cn',league,tier:'L1',authTier:'auth',searchUrl:url,queryPayload:{query:{status:{option:'securable'}}},listings:[{id:'plain',name:'Test',priceAmount:1,priceCurrency:'exalted',itemText:plain}],rawEntries:[] }
  const rejected = marketSnapshot(raw,{expectedLeague:league,queriedAt:now,equipmentSlot:'Amulet'})
  assert.equal(rejected.data[0].itemText,null)
  const item = { rarity:'Rare', name:'魔域 礼器', baseType:'翠玉项链', ilvl:82, explicitMods:[{ description:'+35 最大生命' }] }
  const synthesized = marketSnapshot({...raw,listings:[{id:'synth',name:'魔域 礼器',priceAmount:1,priceCurrency:'exalted'}],rawEntries:[{id:'synth',item}]},{expectedLeague:league,queriedAt:now,equipmentSlot:'Amulet',baseNames:new Map([['翠玉项链','Jade Amulet']])})
  assert.match(synthesized.data[0].itemText, /^Rarity: RARE\n魔域 礼器\nJade Amulet\n/m)
})

test('whole outfits are simulated once, same slots are exclusive, reserves not guarantees', async () => {
  const candidates = [offer('amulet','Amulet',3),offer('boots','Boots',3),offer('helmet','Helmet',2),offer('second-amulet','Amulet',2),offer('stale','Gloves',1),{...offer('belt','Belt',2),kind:'craft',reserve:{amount:1,currency:'divine',checkedAt:now}}]
  candidates[4].queriedAt -= 60_000_000
  const visited=[]
  const result=await planBudget({budget:'10D',candidates,league,now,evaluate: async rows => {
    const ids=rows.map(x=>x.id)
    visited.push(ids.join(','));assert.equal(new Set(rows.map(x=>x.equipmentSlot)).size,rows.length);assert.ok(!ids.includes('stale'))
    return {comparable:true,score:ids.includes('amulet')&&ids.includes('helmet')?100+ids.length:ids.length,metrics:{}}
  }})
  assert.deepEqual(result.plans.map(p=>p.kind),['buy','mixed','staged'])
  assert.equal(visited.length,new Set(visited).size)
  assert.ok(visited.some(v=>v.includes('amulet')&&v.includes('helmet')))
  for(const p of result.plans) {
    assert.ok(p.knownCost+p.craftReserve<=10)
    assert.equal(p.budgetFit,p.kind==='mixed'?'uncertain':'within')
    if(p.kind!=='mixed') assert.equal(p.remaining,10-p.knownCost)
    else assert.equal(p.remaining,null)
  }
  const unknown = await planBudget({budget:'10D',candidates:[offer('boots','Boots',35,'exalted')],league,now,evaluate:async()=>({comparable:true,score:2})})
  assert.equal(unknown.plans[0].budgetFit,'uncertain')
  const quote={realm:'cn',league,checkedAt:now,exPer:{divine:25}}
  const known = await planBudget({budget:'10D',candidates:[offer('boots','Boots',35,'exalted')],league,now,quote,evaluate:async()=>({comparable:true,score:2})})
  assert.equal(known.plans[0].knownCost,1.4)
  assert.throws(()=>parseBudget('0D'),/INVALID_BUDGET/)
  const sameListing = await planBudget({budget:'10D',candidates:[{...offer('first','Ring 1',2),listingId:'actual-same'},{...offer('second','Ring 2',2),listingId:'actual-same'}],league,now,evaluate:async rows=>{ assert.equal(rows.length,1);return {comparable:true,score:1} }})
  assert.equal(sameListing.plans[0].actions.length,1)
})

test('incompatible comparisons withhold deltas; verified zero baselines have no percentage', () => {
  const stamp={gamePatch:'1.0',treeVersion:'1_0',pob2Version:'engine.1'}
  const model=(dps, spirit, versionStamp=stamp)=>characterModel({coreStats:{Life:0,SpiritUnreserved:spirit,Str:25,Dex:60,Int:20}, primaryDps:dps,primaryDpsKey:'FullDPS',weaponSetState:{activeWeaponSet:1}, versionStamp},'Ice Shot')
  const ok={setupMatched:true,requirementsA:true,requirementsB:true}
  assert.equal(compareModels(model(0,4),model(12,4),ok).metrics.dps.percent,null)
  assert.equal(compareModels(model(6,4),model(12,4),ok).metrics.dps.percent,100)
  for (const [other,extra] of [[model(12,-1),ok],[model(12,4,{...stamp,pob2Version:'engine.2'}),ok],[model(12,4),{...ok,setupMatched:false}],[model(12,4),{...ok,requirementsB:null}],[model(12,4),{...ok,gateB:true}]]) {
    const result=compareModels(model(6,4),other,extra);assert.equal(result.comparable,false);assert.equal(result.metrics.dps.delta,null)
  }
  const verified={evalMode:'live_cow',applied:false,cowRollbackVerified:true,before:{strVal:20,reqStr:10,dexVal:60,reqDex:60,intVal:20,reqInt:0}}
  assert.equal(requirementReadback(verified).met,true)
  assert.equal(requirementReadback({...verified,before:{...verified.before,reqDex:65}}).met,false)
  assert.equal(requirementReadback({...verified,applied:true}).met,null)
  const sameBuild=model(6,4), switched={...model(12,4),selectedSkill:'Lightning Arrow',weaponSet:2,values:{...model(12,4).values,life:100}}
  const gear=compareModels(sameBuild,switched,ok)
  assert.equal(gear.metrics.life.delta,null)
  assert.ok(gear.reasons.includes('GEAR_MAIN_SKILL_CHANGED'))
  const bd=compareModels(sameBuild,switched,{...ok,mode:'build'})
  assert.equal(bd.metrics.life.delta,100)
  assert.equal(bd.metrics.dps.delta,null)
  assert.deepEqual(bd.metrics.dps.reasons,['DAMAGE_METRIC_UNCONFIRMED'])
  const unblocked=compareModels(model(6,-3),model(12,4),{...ok,requirementsA:false})
  assert.equal(unblocked.metrics.spirit.delta,7)
  assert.deepEqual(unblocked.readiness,{before:{spirit:'unmet',attributes:'unmet'},after:{spirit:'met',attributes:'met'}})
  assert.equal(unblocked.metrics.dps.delta,null)
})

test('craft normalization preserves one-step probabilities and withholds route and CN price claims', () => {
  const raw={feasible:true,baseType:'Stellar Amulet',ilvl:82,routes:[{profileId:'minimal',converged:true,expectedCostEx:25,p50CostEx:15,p80CostEx:40,p95CostEx:65,policySteps:[{action:'Essence',hitProbability:0.3,missBranches:[{action:'stop'}]},{hitProbability:2}]}]}
  const out=normalizeCraft(raw,{mode:'endgame',now})
  assert.equal(out.routes[0].steps[0].hitChance,0.3)
  assert.equal(out.routes[0].steps[1].hitChance,null)
  assert.equal(out.routes[0].routeSuccessChance,null)
  assert.equal(out.routes[0].chanceWithinBudget,null)
  assert.equal(out.routes[0].expectedCost,null)
  assert.equal(out.routes[0].solverCost.p95,65)
  assert.equal(out.routes[0].playbookComplete,false)
})

test('explicit update sources remain independent; stale check is not current', async () => {
  const build='0.26.0+dev.3d6df1a66009'
  const check=createVersionChecker({clock:()=>now,pob:{run:async args=>args.includes('--cli')?{cli:{current:'0.2.1',latest:'0.2.1',upToDate:true}}:{localPobVersion:build,remotePobVersion:build,checkedAt:now/1000-90,state:'up_to_date'}},brain:async()=>({version:'0.7.1',update:{latest_version:'0.7.1'}}),fetcher: async url=>url.includes('pypi.org')?{ok:true,json:async()=>({info:{version:'0.8.0'}})}:{ok:false}})
  const out=await check()
  assert.equal(out.pobCli.status,'current')
  assert.equal(out.engine.status,'unknown')
  assert.equal(out.poeBrain.status,'update-available')
  assert.equal(out.brainMain.status,'failed')
  assert.equal(out.rules.status,'info')
  const clean=createVersionChecker({clock:()=>now,fetcher:async()=>({ok:false}),pob:{run:async()=>({localPobVersion:build,remotePobVersion:'poe2-v0.2.13',checkedAt:now/1000,state:'update_available',updateAvailable:true})}})
  const cleanOut=await clean()
  assert.equal(cleanOut.engine.status,'update-available')
  assert.equal(cleanOut.engine.latest,'poe2-v0.2.13')
  assert.equal(cleanOut.engine.sourceKey,'verSourceEngine')
})

const auth={principal:{kind:'owner'}}, origin='http://127.0.0.1:9999'
async function send(handler,payload,{peer=auth,method='POST',extra={}}={}) {
  const req=Readable.from([Buffer.from(JSON.stringify(payload))]);req.method=method;req.headers={origin,'content-type':'application/json','x-poe2-companion':'1','sec-fetch-site':'same-origin',...extra}
  const res={headers:{},setHeader(key,value){this.headers[key]=value},end(value){this.data=JSON.parse(value)}}
  await handler(req,res,peer);return res
}
test('index hands the updater action to createActions, not the updater object', () => {
  const source = readFileSync(new URL('../index.js', import.meta.url), 'utf8')
  assert.match(source, /const updater = createUpdater\(/)
  assert.match(source, /createActions\(\{[^}]*applyUpdates:\s*updater\.applyUpdates/)
  assert.match(source, /if \(opts\.cn === true\) args\.push\('--cn'\)/)
})

test('exact Host entry uses owner origin and deferred AI tool is limited to analysis and the shared workspace', async () => {
  const handlers=[], effects=[]
  await apply({webServer:{getOrigin:()=>origin, register(spec){handlers.push(spec);return()=>{}}},effect(f){effects.push(f())}}, {})
  assert.equal(handlers[0].path,API);assert.equal(handlers[0].kind,'exact');assert.equal(handlers[0].auth,'required')
  effects.forEach(f=>f?.())
  const ops=createOperations({actions:{lookup:async x=>x,editDraft:async()=>{throw Error('not allowed')}}})
  const handler=routeHandler({operations:ops,origin:()=>origin})
  assert.equal((await send(handler,{op:'status'},{peer:{principal:{kind:'guest'}}})).statusCode,403)
  assert.equal((await send(handler,{op:'start',action:'refreshLegacyCharacter'},{peer:{principal:{kind:'guest'}}})).statusCode,403)
  assert.equal((await send(handler,{op:'status'},{extra:{origin:'https://evil.test'}})).statusCode,403)
  assert.equal((await send(handler,{op:'status'},{method:'GET'})).statusCode,405)
  assert.equal((await send(handler,{op:'status'},{extra:{'content-length':9999999}})).statusCode,413)
  const resp=await send(handler,{op:'start',action:'lookup',data:{query:'Spirit'}})
  assert.equal(resp.statusCode,202);await ops.wait(resp.data.job.id)
  assert.deepEqual((await send(handler,{op:'job',id:resp.data.job.id})).data.job.result,{query:'Spirit'})
  const ai=deferredTool(ops), signal=new AbortController().signal
  assert.equal(ai.deferLoading,true)
  await assert.rejects(ai.execute({action:'editDraft'},{signal}),/UNSUPPORTED_AI_ACTION/)
  await assert.rejects(ai.execute({action:'refreshLegacyCharacter'},{signal}),/UNSUPPORTED_AI_ACTION/)
  assert.deepEqual(await ai.execute({action:'lookup',data:{query:'Spirit'}},{signal}),{query:'Spirit'})
  const wsRoute=await send(handler,{op:'workspace'})
  assert.equal(wsRoute.statusCode,200)
  assert.deepEqual(Object.keys(wsRoute.data.result).sort(),['baselineId','crafts','pool','results','revision'])
  assert.equal((await send(handler,{op:'workspace'},{peer:{principal:{kind:'guest'}}})).statusCode,403)
  const syncedRoute=await send(handler,{op:'syncWorkspace',data:{baselineId:'x',pool:[]}})
  assert.equal(syncedRoute.statusCode,200)
  assert.equal((await send(handler,{op:'syncWorkspace',data:[]})).statusCode,400)
  assert.deepEqual(await ai.execute({action:'workspace'},{signal}),{revision:0,baselineId:null,pool:[],crafts:[],results:{}})
})

function scenarioFixture({ live = true, legacyWorkbench, breakResistance = false, noImprovement = false, rawCn = null, tradeError = null } = {}) {
  const actualStamp={pob2Version:'eng.1',gamePatch:'1.0.0',treeVersion:'1_0'}
  const calls=[]
  let code, config={}, equipped=[]
  const marketItem=(equipmentSlot, index)=>({id:`item-${index}`,name:equipmentSlot,mods:['+35 to maximum Life'],priceAmount:3,priceCurrency:'divine',itemText:item})
  const pob={
    async load(value,slot){assert.equal(slot,'compare');code=value;equipped=[];config={}},
    async export(slot){assert.equal(slot,'compare');return {code}},
    async spec(spec,slot){assert.equal(slot,'compare');config=spec.configVars},
    async run(args,options){
      calls.push(args)
      const [command,sub]=args
      if(command==='trade') {
        assert.equal(options.trade,true); assert.ok(args.includes('cn'))
        if (tradeError) throw new Error(tradeError)
        const equip=args[args.indexOf('--slot')+1]
        const raw={realm:'cn',league,tier:live?'L1':'L0',authTier:live?'auth':'none',searchUrl:url,queryPayload:{query:{status:{option:'securable'}}},listings:[marketItem(equip,calls.length)]}
        if (rawCn) {
          raw.listings=[{id:'raw-item',name:'魔域 礼器',priceAmount:3,priceCurrency:'divine',mods:['+35 最大生命']}]
          raw.rawEntries=[{id:'raw-item',item:{rarity:'Rare',name:'魔域 礼器',typeLine:'魔域 礼器 翠玉项链',baseType:rawCn?.base||'翠玉项链',ilvl:82,explicitMods:[{description:'+35 最大生命'}]}}]
        }
        return raw
      }
      if(command==='data'&&sub==='translate') {
        assert.ok(args.includes('cn')); assert.notEqual(options?.trade,true)
        if (rawCn?.translate===false) return {ok:true,kind:'translate',items:[]}
        assert.equal(args[2],rawCn?.base||'翠玉项链')
        return {ok:true,kind:'translate',items:[{domain:'base',en:rawCn?.en||'Jade Amulet',localized:args[2]}]}
      }
      if(command==='data'&&sub==='tree') {
        assert.deepEqual(args.slice(3),['--realm','cn','--offline','--limit','24'])
        const entries=[{nodeId:3,name:'Rapid Action',nameZh:'迅捷行动',treeVersion:'1_0'},{nodeId:4,name:'Rapid Action II',nameZh:'迅捷行动二',treeVersion:'1_0'}]
        if(args[2]==='Shared Name') entries.push(...[5,6].map(nodeId=>({nodeId,name:args[2],treeVersion:'1_0'})))
        if(args[2]==='Old Name') entries.push({nodeId:7,name:args[2],treeVersion:'0_4'})
        if(args[2]==='样本轮盘') entries.push({nodeId:8,name:'Wheel Name',zhCn:'样本轮盘'})
        if(args[2]==='Unstamped') entries.push({nodeId:9,name:args[2]})
        return {realm:'cn',count:entries.length,items:entries}
      }
      assert.deepEqual(args.slice(-2),['--target','compare'])
      if(command==='diagnose') return {versionStamp:actualStamp,redTextGate:{required:false},summary:{coreStats:{SpiritUnreserved:2,FireResist:breakResistance?(equipped.length>1?68:equipped.length?75:73):75,ColdResist:75,LightningResist:75,ChaosResist:0},primaryDps:100+(noImprovement?0:equipped.length**2*10),primaryDpsKey:'FullDPS',weaponSetState:{activeWeaponSet:1},versionStamp:actualStamp}}
      if(command==='skills') return {mainSocketGroup:1,groups:[{index:1,isMain:true}],activeSkillDetails:[{isMainGroup:true,groupIndex:1,name:'Ice Shot'}]}
      if(command==='config') return {vars:config,inputs:config}
      if(command==='fix-gaps') return {evalMode:'live_cow',applied:false,cowRollbackVerified:true,before:{strVal:10,reqStr:5,dexVal:20,reqDex:5,intVal:10,reqInt:5}}
      if(command==='what-if'&&sub==='equip') {equipped.push(args[args.indexOf('--slot')+1]);return {applied:true,verified:true}}
      if(command==='what-if'&&sub==='tree') {code='changed';return {applied:true,verified:true}}
      if(command==='tree'&&sub==='inspect') return {allocatedNodes:code==='changed'?[1,3]:[1,2]}
      if(command==='tree'&&sub==='steiner') return {addedNodeIds:[3]}
      if(command==='tree'&&sub==='rank-wheels') return {wheels:[{notableIds:[8],notableNames:['Wheel Name']}]}
      if(command==='items') return {slots:[],items:[]}
      throw new Error(`Unexpected mock: ${args.join(' ')}`)
    },
  }
  const ops=createOperations({clock:()=>now,runners:{refresh:async ({source})=>({code:source,summary:{ok:true},provenance:{realm:'cn',league,engineBuild:'eng.1'}})},actions:createActions({pob,legacyWorkbench})})
  const run=async (action,input)=>ops.wait(ops.start(action,input).id)
  return {ops,run,calls}
}

test('named tree targets resolve exact current-tree aliases, but never guess a route', async () => {
  const {ops,run,calls}=scenarioFixture()
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const runPath=(nodes)=>run('rankDraft',{baselineId,kind:'steiner',nodes})
  const exact=await runPath(['Rapid Action','迅捷行动','样本轮盘','12'])
  assert.equal(exact.status,'completed',exact.error)
  assert.deepEqual(calls.findLast(args=>args[1]==='steiner').slice(2,4),['--targets','3,8,12'])
  assert.equal(exact.result.data.resolvedNodes[0].nodeId,3)
  const priorRoutes=calls.filter(args=>args[1]==='steiner').length
  const unresolved=await runPath(['Rapid','Shared Name','Old Name','Unstamped'])
  assert.equal(unresolved.status,'completed',unresolved.error)
  assert.equal(unresolved.result.status,'needsInput')
  assert.deepEqual(unresolved.result.data.unresolvedNodes.map(x=>x.reason),['TREE_NAME_NOT_EXACT','TREE_NAME_AMBIGUOUS','TREE_NAME_VERSION_MISMATCH','TREE_NAME_VERSION_MISMATCH'])
  assert.deepEqual(unresolved.result.data.unresolvedNodes[1].candidates.map(x=>x.nodeId),[5,6])
  assert.equal(calls.filter(args=>args[1]==='steiner').length,priorRoutes)
  const bad=await runPath(['--help'])
  assert.equal(bad.error,'INVALID_TEXT')
  assert.equal(calls.some(args=>args[2]==='--help'),false)
})

test('market listing-to-try-on is shared across callers and cannot leak provider payloads', async () => {
  const {ops,run,calls}=scenarioFixture()
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const found=await run('findGear',{baselineId,equipmentSlot:'Amulet',mustHave:'+35'})
  assert.equal(found.status,'completed',found.error)
  const offer=found.result.data.offers[0]
  assert.equal(offer.tryable,true)
  assert.equal(offer.marketLink?.url,url)
  assert.equal(offer.marketLink?.kind,'search')
  assert.equal(found.result.provenance.realm,'cn')
  assert.equal(found.result.provenance.league,league)
  assert.equal(found.result.provenance.queriedAt,now)
  const tradeCall=calls.find(call=>call[0]==='trade')
  assert.equal(tradeCall.includes('--target'),false,'trade search does not accept --target')
  assert.equal(tradeCall[tradeCall.indexOf('--slot')+1],'Amulet')
  assert.doesNotMatch(JSON.stringify(found.result),/itemText|rawEntries|POESESSID/)
  const data={baselineId,offerIds:[offer.id],scenario:'map'}
  const panel=(await run('compareGear',data)).result
  const chat=await deferredTool(ops).execute({action:'compareGear',data},{signal:new AbortController().signal})
  assert.deepEqual(chat,JSON.parse(JSON.stringify(panel)))
  assert.equal(panel.data[0].comparison.metrics.dps.delta,10)
  await assert.rejects(deferredTool(ops).execute({action:'findGear',data:{...data,confirmed:true}},{signal:new AbortController().signal}),/UNSUPPORTED_AI_ACTION|MARKET_APPROVAL_REQUIRED/)
  assert.equal(calls.filter(c=>c[0]==='trade').length,1)
  const {provenance:{baselineId:next}}=await ops.refreshCharacter({source:'other'})
  const stale=await run('compareGear',{...data,baselineId:next})
  assert.equal(stale.error,'OFFER_EXPIRED_OR_NOT_SIMULATABLE')
})

test('CN trade search translates rare bases once, synthesizes try-on text, and fails closed when translation is missing', async () => {
  const translated=scenarioFixture({rawCn:true})
  const {provenance:{baselineId}}=await translated.ops.refreshCharacter({source:'starter'})
  const found=await translated.run('findGear',{baselineId,equipmentSlot:'Amulet'})
  assert.equal(found.status,'completed',found.error)
  assert.equal(found.result.data.offers[0].tryable,true)
  const translateCalls=translated.calls.filter(call=>call[0]==='data'&&call[1]==='translate')
  assert.deepEqual(translateCalls,[['data','translate','翠玉项链','--realm','cn']])
  const offer=found.result.data.offers[0]
  const compared=await translated.run('compareGear',{baselineId,offerIds:[offer.id],scenario:'map'})
  assert.equal(compared.status,'completed',compared.error)
  assert.equal(compared.result.data[0].comparison.metrics.dps.delta,10)
  await translated.run('findGear',{baselineId,equipmentSlot:'Amulet'})
  assert.equal(translated.calls.filter(call=>call[0]==='data'&&call[1]==='translate').length,1)
  const unresolved=scenarioFixture({rawCn:{translate:false}})
  const {provenance:{baselineId:other}}=await unresolved.ops.refreshCharacter({source:'starter'})
  const missing=await unresolved.run('findGear',{baselineId:other,equipmentSlot:'Amulet'})
  assert.equal(missing.status,'completed',missing.error)
  assert.equal(missing.result.data.offers[0].tryable,false)
  assert.equal(missing.result.data.offers[0].itemText,undefined)
})

test('only one-time DSH approval can start chat market search, then sidebar uses the identical offer', async () => {
  const {ops,run,calls}=scenarioFixture()
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const agent={id:'mock-owner-session'}, signal=new AbortController().signal
  const ask=[]
  let outcome='rejected'
  const tool=deferredTool(ops,{allowCnTrade:true,approval:{request:async input=>{ask.push(input);return outcome}}})
  const query={action:'findGear',data:{baselineId,equipmentSlot:'Amulet',confirmed:true}}
  await assert.rejects(tool.execute(query,{signal}),/MARKET_APPROVAL_REQUIRED/)
  await assert.rejects(tool.execute(query,{signal,agent,callId:'call-rejected'}),/MARKET_APPROVAL_REQUIRED/)
  assert.equal(calls.filter(c=>c[0]==='trade').length,0)
  outcome='allowed-once'
  const chat=await tool.execute(query,{signal,agent,callId:'call-approved'})
  const panel=(await run('readLastMarket',{baselineId})).result
  assert.deepEqual(chat,JSON.parse(JSON.stringify(panel)))
  const data={baselineId,offerIds:[chat.data.offers[0].id],scenario:'map'}
  assert.deepEqual(await tool.execute({action:'compareGear',data},{signal}),JSON.parse(JSON.stringify((await run('compareGear',data)).result)))
  assert.deepEqual(ask.map(request=>request.callId),['call-rejected','call-approved'])
  assert.equal(ask[1].agent,agent)
  assert.equal(calls.filter(c=>c[0]==='trade').length,1)
  assert.equal(calls.find(c=>c[0]==='trade').includes('--slot'),true)
})

test('chat market authorization never covers an unscoped name or type query', async () => {
  const {ops,calls}=scenarioFixture()
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const approvals=[]
  const tool=deferredTool(ops,{allowCnTrade:true,approval:{request:async request=>{approvals.push(request);return 'allowed-once'}}})
  const cases=[{kind:'type',query:'Stellar Amulet'},{kind:'name',query:'Any Name'},{kind:'slot',query:'Not part of slot scope'}]
  for (const [i,extra] of cases.entries()) {
    const data={baselineId,equipmentSlot:'Boots',...extra}
    await assert.rejects(tool.execute({action:'findGear',data},{agent:{id:'mock-owner-session'},callId:`wrong-scope-${i}`,signal:new AbortController().signal}),/^Error: MARKET_CHAT_SLOT_ONLY/)
    assert.equal(approvals.length,0,'invalid scope must never reach the owner approval dialog')
    assert.equal(calls.filter(args=>args[0]==='trade').length,0)
  }
})

test('10D auto-search uses scoped offers and re-evaluates a full set; missing auth stops search', async () => {
  for (const live of [true,false]) {
    const {ops,run,calls}=scenarioFixture({live})
    const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
    const job=await run('planUpgrades',{baselineId,totalBudget:'10D',autoSearch:true,searchSlots:['Amulet','Boots'],mustHave:'+35'})
    assert.equal(job.status,'completed',job.error)
    const {plans,searched,skippedSlots,evaluated,elapsedMs}=job.result.data
    assert.equal(calls.filter(c=>c[0]==='trade').length,live?2:1)
    assert.ok(elapsedMs>=0)
    if (!live) {assert.equal(plans.length,0);assert.deepEqual(skippedSlots,['Boots']);assert.deepEqual(job.progress,{phase:'searchMarket',completed:1,max:2});assert.ok(searched[0].warnings.includes('CN_LIVE_UNAVAILABLE'));continue}
    assert.deepEqual(skippedSlots,[])
    assert.deepEqual(job.progress,{phase:'simulateOutfits',completed:evaluated,max:24})
    const buy=plans.find(p=>p.kind==='buy')
    assert.equal(buy.actions.length,2);assert.equal(buy.knownCost,6);assert.equal(buy.remaining,4)
    assert.equal(buy.result.metrics.dps.delta,40)
  }
})

test('auto-search without CN authorization keeps the localized authorization code instead of a generic failure', async () => {
  const {ops,run,calls}=scenarioFixture({tradeError:'CN_TRADE_NOT_AUTHORIZED'})
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const job=await run('planUpgrades',{baselineId,totalBudget:'10D',autoSearch:true,searchSlots:['Amulet','Boots']})
  assert.equal(job.status,'completed',job.error)
  const {searched,skippedSlots}=job.result.data
  assert.equal(calls.filter(c=>c[0]==='trade').length,1)
  assert.deepEqual(skippedSlots,['Boots'])
  assert.deepEqual(searched[0].warnings,['CN_TRADE_NOT_AUTHORIZED'])
  assert.ok(job.result.warnings.includes('CN_TRADE_NOT_AUTHORIZED'))
  assert.ok(!job.result.warnings.includes('CN_SEARCH_NOT_COMPLETED'))
  const generic=scenarioFixture({tradeError:'unexpected trade failure'})
  const genericId=(await generic.ops.refreshCharacter({source:'starter'})).provenance.baselineId
  const fallback=await generic.run('planUpgrades',{baselineId:genericId,totalBudget:'10D',autoSearch:true,searchSlots:['Amulet']})
  assert.deepEqual(fallback.result.data.searched[0].warnings,['CN_SEARCH_NOT_COMPLETED'])
  assert.equal(generic.calls.filter(c=>c[0]==='trade').length,1)
})

test('10D is a ceiling: a 3D legal single beats a 9D outfit below the floor, or keep the current build', async () => {
  const {ops,run,calls}=scenarioFixture({breakResistance:true})
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const state={baselineId,totalBudget:'10D',resistanceFloor:75,autoSearch:true,searchSlots:['Amulet','Boots','Helmet']}
  const screened=await run('planUpgrades',state)
  assert.equal(screened.status,'completed',screened.error)
  const data=screened.result.data
  assert.equal(data.recommendation.knownCost,3)
  assert.equal(data.recommendation.remaining,7)
  assert.equal(data.recommendation.actions.length,1)
  assert.equal(data.bestCombination,null)
  assert.equal(data.evaluated,7)
  assert.ok(screened.result.warnings.includes('OUTFIT_RESISTANCE_BELOW_FLOOR'))
  assert.equal(calls.filter(call=>call[0]==='what-if'&&call[1]==='equip').length,12)
  const same=scenarioFixture({noImprovement:true})
  const sameId=(await same.ops.refreshCharacter({source:'starter'})).provenance.baselineId
  const unchanged=await same.run('planUpgrades',{...state,baselineId:sameId})
  assert.equal(unchanged.result.data.recommendation.kind,'keep')
  assert.equal(unchanged.result.data.recommendation.remaining,10)
})

test('draft revisions and read-only path results remain tied to their exact baseline', async () => {
  const {ops,run}=scenarioFixture()
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const created=(await run('createDraft',{baselineId,name:'Test'})).result.data
  assert.equal(created.stale,false)
  assert.equal((await ops.getStatus()).provenance.baselineId,baselineId)
  const draftId=created.id
  const change={kind:'tree',node:3}
  const edited=await run('editDraft',{draftId,revision:1,change})
  assert.equal(edited.result?.data.revision,2,edited.error)
  const conflict=await run('editDraft',{draftId,revision:1,change})
  assert.equal(conflict.error,'DRAFT_REVISION_CONFLICT')
  const trial=await run('compareBuilds',{draftId,revision:2,scenario:'map'})
  assert.equal(trial.result?.data.comparable,true,trial.error)
  assert.deepEqual(trial.result.data.transitionCosts,{respecNodes:1,addedNodes:1,changedGear:[],currencyCost:null})
  const route=(await run('rankDraft',{draftId,revision:2,kind:'steiner',nodes:['3']})).result.data
  assert.deepEqual(route,{addedNodeIds:[3],resolvedNodes:[{nodeId:3}],draftId,revision:2})
  assert.equal((await run('exportDraft',{draftId,revision:2})).result.data.code,'changed')
  await ops.refreshCharacter({source:'other'})
  assert.equal((await run('listDrafts',{})).result.data[0].stale,true)
  assert.equal((await run('undoDraft',{draftId,revision:2})).result.data.revision,3)
  assert.equal((await run('exportDraft',{draftId,revision:3})).result.data.code,'starter')
})

test('legacy wb migration is explicit, retriable and idempotent without replacing any draft', async () => {
  let reads=0
  const legacyWorkbench={id:'known-wb',read:async()=>{ if(++reads===1) throw new Error('LEGACY_DRAFT_UNREADABLE');return 'old-wb' }}
  const {ops,run}=scenarioFixture({legacyWorkbench})
  const {provenance:{baselineId}}=await ops.refreshCharacter({source:'starter'})
  const existing=(await run('createDraft',{baselineId,name:'Already here'})).result.data
  const attempt=(name)=>run('migrateLegacyDraft',{baselineId,name})
  assert.equal((await attempt('Old draft')).error,'LEGACY_DRAFT_UNREADABLE')
  assert.equal((await run('listDrafts',{})).result.data.length,1)
  assert.equal((await attempt('Already here')).error,'DRAFT_NAME_IN_USE')
  const transferred=(await attempt('Old draft')).result?.data
  assert.equal(transferred?.origin,'legacy')
  assert.equal(transferred?.baseId,baselineId)
  const repeated=(await attempt('Another name')).result?.data
  assert.equal(repeated?.id,transferred.id)
  assert.equal(reads,2)
  assert.equal((await run('listDrafts',{})).result.data.length,2)
  assert.equal((await run('exportDraft',{draftId:existing.id,revision:1})).result.data.code,'starter')
  assert.equal((await run('exportDraft',{draftId:transferred.id,revision:1})).result.data.code,'old-wb')
})

test('enabling AI registers the read, pool and plan tools together', async () => {
  const registered=[], effects=[]
  const tools={register(tool){registered.push(tool);return ()=>{}}}
  const ctx={
    webServer:{getOrigin:()=>origin,register(){return ()=>{}}},
    effect(fn){const cleanup=fn();if(typeof cleanup==='function')effects.push(cleanup)},
    get(name){if(name==='tools')return tools;if(name==='approval')return {request:async()=>'rejected'};return undefined},
  }
  await apply(ctx,{enableAiTool:true})
  assert.deepEqual(registered.map(tool=>tool.name),['poe2_panel_read','poe2_panel_update_pool','poe2_panel_record_plan'])
  const [read,pool,plan]=registered
  assert.equal(read.parameters.properties.action.enum.includes('listDrafts'),true)
  assert.equal(read.parameters.properties.action.enum.includes('updatePool'),false)
  assert.deepEqual(pool.parameters.required,['baselineId'])
  assert.equal(plan.deferLoading,true)
  assert.deepEqual(plan.parameters.required.slice().sort(),['baselineId','plans'])
  assert.equal(plan.parameters.properties.plans.type,'array')
  assert.ok(plan.parameters.properties.plans.items.properties.actions.items.properties.slot.enum.includes('Body Armour'))
  assert.equal(typeof plan.output.render,'function')
  assert.equal(typeof plan.execute,'function')
  effects.forEach(fn=>fn())
})
