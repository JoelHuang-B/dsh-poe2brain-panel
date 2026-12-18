import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import vm from 'node:vm'

const code = await readFile(new URL('../client.js',import.meta.url),'utf8')
const time=1700100000000, baselineId='a'.repeat(64)
const baseline={data:{card:{build:{level:58,classNameZh:'行者'},values:{dps:0,spirit:-2},alerts:[{id:'spirit',value:-2,priority:'blocking'}],selectedSkill:'冰霜射击'}},warnings:[],provenance:{realm:'cn',baselineId,importedAt:time,scenario:'as-imported'}}
const link={kind:'search',url:'https://poe.game.qq.com/trade2/search/poe2/TestLeague/abc123'}
const found={data:{offers:[{id:'1',name:'Stellar',price:{amount:3,currency:'divine'},marketLink:link,tryable:true,equipmentSlot:'Amulet',mods:['+35 to Life']}],search:link},provenance:{queriedAt:time,league:'TestLeague'}}
const outputs={listDrafts:{data:[]},findGear:found,compareGear:{data:[{id:'1',comparison:{comparable:true,metrics:{dps:{before:0,after:12,delta:12,percent:null}}}}]},rankDraft:{data:{wheels:[{notableNamesZh:['样本轮盘'],pointsNeeded:4,gainPerPoint:3,totalMetricGain:12}]}},planCraft:{data:{id:'craft1',mode:'endgame',base:'Stellar Amulet',feasible:true,routes:[{steps:[{action:'Essence',materials:['Example'],hitChance:.4}],playbookComplete:false,solverCost:{p95:80}}]}},checkVersions:{data:{pobCli:{status:'current',current:'0.2.13',latest:'0.2.13',sourceKey:'verSourcePobCli'},engine:{status:'current',current:'0.26.0+dev.abc',latest:'0.26.0+dev.abc',dataVersion:'data-30',treeVersion:'1_0',sourceKey:'verSourceEngine'}}}}

function mount(language, { snapshot = baseline, jobResult, outputs: extraOutputs, hook } = {}) {
  let active, root, output, pendingEffects=[], dictionaries, tab, reads=0
  const missing=new Set(), calls=[], componentStates=new Map(), jobs=new Map()
  const timers=new Map(); let timerSeq=0
  const intervals=new Map(); let intervalSeq=0
  const mockedReact={
    createElement(type,props,...children){return {type,props:{...props,children:children.length===1?children[0]:children},children:children.flat(Infinity)}},
    useState(initial){const scope=active, idx=scope.position++;if(!(idx in scope.cells))scope.cells[idx]=typeof initial==='function'?initial():initial;return [scope.cells[idx],value=>{scope.cells[idx]=typeof value==='function'?value(scope.cells[idx]):value}]},
    useRef(initial){const idx=active.position++;return active.cells[idx]??(active.cells[idx]={current:initial})},
    useEffect(effect,deps){const idx=active.position++;const prev=active.cells[idx];const changed=!prev||!deps||!prev.deps||deps.length!==prev.deps.length||deps.some((d,i)=>!Object.is(d,prev.deps[i]));if(!changed)return;if(prev&&typeof prev.cleanup==='function')prev.cleanup();const cell={deps:deps||null};active.cells[idx]=cell;pendingEffects.push(()=>{const cleanup=effect();if(typeof cleanup==='function')cell.cleanup=cleanup})},
  }
  const fetch=async (_url,opts)=>{
    const p=JSON.parse(opts.body);calls.push(p)
    let response
    if(p.op==='status')reads++
    const overridden=hook?.(p)
    if(overridden){response=overridden}
    else if(p.op==='status'){response={result:snapshot}}
    else if(p.op==='workspace'){response={result:snapshot.workspace||{revision:0,baselineId:snapshot.provenance?.baselineId||null,pool:[],crafts:[],results:{}}}}
    else if(p.op==='workspace-revision'){const w=snapshot.workspace||{};response={result:{revision:Number.isInteger(w.revision)?w.revision:0,baselineId:w.baselineId??snapshot.provenance?.baselineId??null}}}
    else if(p.op==='syncWorkspace'){const w=snapshot.workspace||{};const base=Number.isInteger(w.revision)?w.revision:0;response={result:{baselineId:p.data.baselineId,revision:p.data.revision===base?base+1:base,pool:p.data.pool,crafts:p.data.crafts,merged:false}}}
    else if(p.op==='start'){const id=String(calls.length);jobs.set(id,[p.action,p.data]);response={job:{id,status:'queued',action:p.action}}}
    else if(p.op==='cancel'){response={job:{id:p.id,status:'cancelling'}}}
    else {const [action,data]=jobs.get(p.id);const result=extraOutputs?.[action]||outputs[action]||{data:{}};response={job:{id:p.id,status:'completed',action,result:{provenance:{baselineId},...result},...await jobResult?.(action,data)}}}
    return {ok:true,json:async()=>({ok:true,...response})}
  }
  const locale={bind:()=>key=>{if(!Object.hasOwn(dictionaries[language],key)){missing.add(key);return `??${key}`}return dictionaries[language][key]}, register(_ns,d){dictionaries=d;return ()=>{}}}
  const slots={inject(_name,f){return f()},register(meta,f){assert.equal(meta.key,'poe2brain/panel');root=f({});return()=>{}}}
  const ctx={effect:f=>f(),locale,slots,sidebarRightTabs:{register(x){tab=x;return()=>{}}}}
  const win={__ModuleLoader__:{load(mod){assert.equal(mod.id,'@local/dsh-poe2brain-panel');mod.factory(name=>{assert.equal(name,'react');return mockedReact}).apply(ctx)}}}
  vm.runInNewContext(code,{window:win,fetch,AbortController,Date,Intl,URL,document:{addEventListener(){},removeEventListener(){}},
    setTimeout:(fn,ms=0)=>{const id=++timerSeq;if(ms>=1000)timers.set(id,fn);else queueMicrotask(fn);return id},
    clearTimeout:id=>{timers.delete(id)},
    setInterval:(fn,ms=0)=>{const id='i'+(++intervalSeq);intervals.set(id,fn);return id},
    clearInterval:id=>{intervals.delete(id)}})
  const tree=(node,path='root')=>{
    if(!node||typeof node!=='object')return node
    if(typeof node.type==='function'){
      const key=path+'/'+node.type.name
      if(!componentStates.has(key))componentStates.set(key,{cells:[]})
      active=componentStates.get(key);active.position=0
      return tree(node.type(node.props),key)
    }
    return {...node,children:node.children.filter(x=>x!==false&&x!=null).map((x,i)=>tree(x,path+'/'+i))}
  }
  const find=(node,predicate)=>node&&typeof node==='object' ? (predicate(node)?node:node.children.map(x=>find(x,predicate)).find(Boolean)) : undefined
  const string=(n)=>typeof n==='string'||typeof n==='number'?String(n):n&&typeof n==='object'&&n.type!=='style'?n.children.map(string).join(' '):''
  const redraw=()=>{output=tree(root);const effects=pendingEffects;pendingEffects=[];effects.forEach(f=>f());return output}
  const settle=async()=>{for(let i=0;i<28;i++)await Promise.resolve();redraw()}
  const advanceTimers=(ms=3000)=>{if(ms<1000)return;const due=[...timers.values()];timers.clear();due.forEach(fn=>fn());redraw()}
  const tick=async()=>{for(const fn of [...intervals.values()]) await fn();await settle();await settle()}
  const click=async label=>{const node=find(output,n=>n.type==='button'&&string(n)===label);assert.ok(node,`Missing button: ${label}`);assert.ok(!node.props.disabled,`Disabled button: ${label}`);await node.props.onClick();await settle()}
  const set=(label,value)=>{const wrap=find(output,n=>n.type==='label'&&string(n.children[0])===label);assert.ok(wrap,`Missing field: ${label}`);const control=wrap.children[1];control.props.onChange({target:{value}});redraw()}
  redraw()
  return {tab,calls,missing,settle,advanceTimers,tick,click,set,readCount:()=>reads,text:()=>string(output),find:p=>find(output,p),keys:()=>Object.keys(dictionaries.zh).sort().join(',')===Object.keys(dictionaries.en).sort().join(',')}
}

test('mocked Host client: dashboard→learn→CN offer→try on→draft wheel→craft→versions',async()=>{
  const ui=mount('zh');await ui.settle()
  assert.equal(ui.tab.id,'poe2brain/panel');assert.ok(ui.keys());assert.match(ui.text(),/行者/);assert.match(ui.text(),/冰霜射击/);assert.match(ui.text(),/实际导入时间/)
  assert.equal(ui.readCount(),1)
  await ui.click('可用精魂 -2');assert.match(ui.text(),/规则／数据查询/)
  await ui.click('提升');await ui.click('搜索国服市集')
  assert.equal(ui.find(n=>n.type==='a'&&n.props.href===link.url)?.props.rel,'noopener noreferrer')
  assert.doesNotMatch(ui.text(),/查看此挂牌/)
  await ui.click('试穿比较');assert.ok(ui.calls.some(c=>c.action==='compareGear'&&c.data.offerIds[0]==='1'&&!c.data.item))
  assert.match(ui.text(),/提升预览/);assert.match(ui.text(),/主伤害 \+12/)
  await ui.click('纳入预算池');await ui.click('整套预算方案');assert.match(ui.text(),/Stellar/)
  await ui.click('试构筑');await ui.click('天赋轮盘');await ui.click('天赋轮盘排行');assert.match(ui.text(),/样本轮盘/);assert.match(ui.text(),/每点收益/)
  await ui.click('做装备');assert.match(ui.text(),/提升预览/);assert.match(ui.text(),/主伤害 \+12/);await ui.click('冲毕业装');ui.set('底材','Stellar Amulet');ui.set('必须词缀／档位，每行一个','life');await ui.click('求解当前路线')
  assert.match(ui.text(),/40%/);assert.match(ui.text(),/整条路线成功率 无法估算/)
  assert.doesNotMatch(ui.text(),/求解器优先路线/)
  await ui.click('版本与数据');await ui.click('重新检查各来源');assert.match(ui.text(),/0\.2\.13/);assert.match(ui.text(),/已与来源匹配/)
  assert.match(ui.text(),/来源：pob2 update --check --cli/);assert.match(ui.text(),/来源：pob2 update --check/);assert.match(ui.text(),/规则数据/);assert.match(ui.text(),/天赋树版本/)
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='全部更新')?.props.disabled,true)
  assert.deepEqual([...ui.missing],[])
})

test('named path input keeps spaces and can disambiguate one target', async () => {
  const ui=mount('zh',{jobResult:async(action,data)=>action==='rankDraft'&&data.nodes[0]==='Shared Name'?{result:{provenance:{baselineId},data:{unresolvedNodes:[{index:0,query:'Shared Name',reason:'TREE_NAME_AMBIGUOUS',candidates:[{nodeId:5,nameZh:'共享名'}]}]}}}:undefined})
  await ui.settle();await ui.click('试构筑');await ui.click('天赋轮盘')
  const label='天赋名或节点 ID（用逗号分隔，可留空）'
  ui.set(label,'Shared Name，12')
  await ui.click('天赋查路径')
  assert.deepEqual(ui.calls.findLast(c=>c.action==='rankDraft').data.nodes,['Shared Name','12'])
  assert.match(ui.text(),/节点名不唯一/)
  await ui.click('共享名 · #5');await ui.click('天赋查路径')
  assert.deepEqual(ui.calls.findLast(c=>c.action==='rankDraft').data.nodes,['5','12'])
  assert.deepEqual([...ui.missing],[])
})

test('empty first open bootstraps once and shows the character snapshot', async () => {
  const loaded = { ...baseline, legacyConfigured:true, provenance:{ ...baseline.provenance, characterSource:'legacy' } }
  const ui=mount('zh',{
    snapshot:{ status:'unavailable', legacyConfigured:true },
    jobResult:async action=>action==='refreshLegacyCharacter'?{result:loaded}:undefined,
  })
  await ui.settle()
  assert.deepEqual(ui.calls.filter(c=>c.op==='start'), [{op:'start',action:'refreshLegacyCharacter',data:{onlyIfEmpty:true}}])
  assert.match(ui.text(),/冰霜射击/)
  const bootstrapSummary=JSON.stringify(ui.find(n=>n.props?.className==='p2c-panel-details p2c-snapshot')?.children?.[0]||null)
  assert.match(bootstrapSummary,/角色快照/)
  assert.match(bootstrapSummary,/实际导入时间/)
  assert.match(ui.text(),/角色快照/)
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='角色体检'),undefined)
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='精魂核算'),undefined)
  assert.equal(ui.find(n=>n.type==='button'&&n.props['aria-current']==='page')?.children[0],'学习')
  assert.deepEqual([...ui.missing],[])
})

test('cached open does no import; failed refresh keeps the character and last import timestamp', async () => {
  const deferred=Promise.withResolvers()
  const snapshot={ ...baseline, legacyConfigured:true, provenance:{ ...baseline.provenance, characterSource:'legacy' } }
  const ui=mount('zh',{snapshot,jobResult:async action=>action==='refreshLegacyCharacter'?deferred.promise:undefined})
  await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='start').length,0)
  const timestamp=ui.find(n=>n.type==='time')?.props.dateTime
  assert.equal(timestamp,new Date(time).toISOString())
  const refresh=ui.click('刷新角色')
  await ui.settle()
  assert.match(ui.text(),/仍显示上次成功快照/)
  assert.match(ui.text(),/冰霜射击/)
  deferred.resolve({status:'failed',error:'LEGACY_CHARACTER_MISSING'})
  await refresh
  const failedSummary=()=>JSON.stringify(ui.find(n=>n.type==='summary'))
  assert.match(failedSummary(),/刷新未完成/)
  assert.ok(!failedSummary().includes('实际导入时间'))
  assert.equal(ui.find(n=>n.type==='time'),undefined)
  assert.ok(ui.find(n=>n.props?.className==='p2c-snapshot-time is-error'))
  assert.match(ui.text(),/未找到旧面板的角色配置/)
  ui.advanceTimers(3000)
  assert.equal(ui.find(n=>n.type==='time')?.props.dateTime,timestamp)
  assert.ok(!failedSummary().includes('刷新未完成'))
  assert.ok(ui.find(n=>n.props?.className==='p2c-snapshot-time'))
  assert.match(ui.text(),/冰霜射击/)
  assert.deepEqual(ui.calls.find(c=>c.action==='refreshLegacyCharacter').data,{})
})

test('a manual snapshot is not auto-replaced by the legacy source', async () => {
  const ui=mount('en',{snapshot:{...baseline,legacyConfigured:true,provenance:{...baseline.provenance,characterSource:'manual'}}})
  await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='start').length,0)
  assert.equal(ui.readCount(),1)
  assert.match(ui.text(),/Imported at:/)
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='Refresh character'),undefined)
  await ui.click('Switch character')
  assert.equal(ui.find(n=>n.props?.className==='p2c-modal p2c-roster-modal')?.props.role,'dialog')
  assert.ok(ui.find(n=>n.type==='button'&&n.children[0]==='Switch to old panel character'))
  assert.deepEqual([...ui.missing],[])
})

test('character bar keeps roster, rename and import controls in the persistent header', async () => {
  const chars={...baseline,legacyConfigured:true,provenance:{...baseline.provenance,characterSource:'manual'},characters:[
    {id:'char-b',name:'行者乙',classNameZh:'行者',level:58,active:true},
    {id:'char-a',name:'旧角色甲',classNameZh:'武僧',ascendClassNameZh:'夏乌拉追随者',level:68,active:false},
  ]}
  const swapped={...chars,provenance:{...chars.provenance,baselineId:'b'.repeat(64)},characters:[
    {id:'char-b',name:'行者乙',classNameZh:'行者',level:58,active:false},
    {id:'char-a',name:'旧角色甲',classNameZh:'武僧',ascendClassNameZh:'夏乌拉追随者',level:68,active:true},
  ]}
  const ui=mount('zh',{snapshot:chars,jobResult:async action=>action==='switchCharacter'?{result:swapped}:['renameCharacter','refreshCharacter'].includes(action)?{result:chars}:undefined})
  await ui.settle()
  const root=ui.find(n=>n.props?.className==='p2c')
  const nav=root.children.find(child=>child.type==='nav')
  const header=root.children.find(child=>child.type==='header')
  const scroll=root.children.find(child=>child.props?.className==='p2c-scroll')
  assert.ok(nav)
  assert.deepEqual(nav.children.map(child=>child.children[0]),['学习','提升','试构筑','做装备'])
  assert.ok(root.children.indexOf(header)<root.children.indexOf(nav))
  assert.ok(root.children.indexOf(nav)<root.children.indexOf(scroll))
  const heros=[];(function walk(node){if(!node||typeof node!=='object')return;if(node.props?.className?.split(' ').includes('p2c-hero'))heros.push(node);node.children?.forEach(walk)})(root)
  assert.equal(heros.length,1)
  assert.match(ui.text(),/实际导入时间/)
  assert.match(ui.text(),/角色快照/)
  assert.equal(ui.find(n=>n.props?.className==='p2c-hero-gains'),undefined)
  const snapshot=ui.find(n=>n.props?.className==='p2c-panel-details p2c-snapshot')
  assert.ok(snapshot)
  assert.equal(snapshot.props.open,undefined)
  const snapshotSummaryJson=JSON.stringify(snapshot.children[0])
  assert.match(snapshotSummaryJson,/角色快照/)
  assert.match(snapshotSummaryJson,/实际导入时间/)
  assert.equal(ui.find(n=>n.props?.className==='p2c-character-meta'),undefined)
  const headerJson=JSON.stringify(header)
  assert.match(headerJson,/切换角色/)
  assert.match(headerJson,/实际导入时间/)
  assert.match(headerJson,/角色快照/)
  assert.doesNotMatch(headerJson,/更多数值与版本|角色体检|精魂核算/)
  assert.doesNotMatch(headerJson,/提升预览/)
  assert.match(ui.text(),/行者乙/)
  assert.equal(ui.find(n=>n.props?.className==='p2c-modal-backdrop'),undefined)
  assert.equal(ui.find(n=>n.props?.className==='p2c-modal-body p2c-roster'),undefined)
  await ui.click('切换角色')
  assert.equal(ui.find(n=>n.props?.className==='p2c-modal p2c-roster-modal')?.props.role,'dialog')
  assert.ok(ui.find(n=>n.props?.className==='p2c-modal-body p2c-roster'))
  assert.match(ui.text(),/旧角色甲/)
  const nameButton=ui.find(n=>n.type==='button'&&n.props?.className==='p2c-hero-name')
  await nameButton.props.onClick();await ui.settle()
  ui.find(n=>n.type==='input'&&n.props?.['aria-label']==='角色名').props.onChange({target:{value:'新名字'}})
  await ui.settle()
  await ui.click('保存名称')
  assert.deepEqual(ui.calls.find(c=>c.action==='renameCharacter'),{op:'start',action:'renameCharacter',data:{id:'char-b',name:'新名字'}})
  ui.set('构筑分享码或受支持的 HTTPS 分享链接','https://www.wegame.com.cn/example?private=fixture')
  ui.set('角色备注名（可选）','新导入角色')
  await ui.click('导入／换角色')
  const imported=ui.calls.find(c=>c.action==='refreshCharacter')
  assert.equal(imported.data.source,'https://www.wegame.com.cn/example?private=fixture')
  assert.equal(imported.data.name,'新导入角色')
  assert.equal(imported.data.newCharacter,true)
  assert.equal(ui.find(n=>n.props?.className==='p2c-modal-backdrop'),undefined)
  await ui.click('切换角色')
  assert.ok(ui.find(n=>n.props?.className==='p2c-modal p2c-roster-modal'))
  const pick=ui.find(n=>n.type==='button'&&n.props?.className==='p2c-roster-item'&&n.children.some(child=>child?.props?.className==='p2c-roster-id'&&child.children.some(line=>line.children?.[0]==='旧角色甲')))
  await pick.props.onClick();await ui.settle()
  assert.deepEqual(ui.calls.find(c=>c.action==='switchCharacter'),{op:'start',action:'switchCharacter',data:{id:'char-a'}})
  assert.equal(ui.find(n=>n.props?.className==='p2c-modal-backdrop'),undefined)
  assert.deepEqual([...ui.missing],[])
})

test('refresh is offered without a legacy source and a failed refresh keeps the snapshot', async () => {
  const deferred=Promise.withResolvers()
  const snapshot={...baseline,legacyConfigured:false,provenance:{...baseline.provenance,characterSource:'manual'}}
  const ui=mount('zh',{snapshot,jobResult:async action=>action==='refreshLegacyCharacter'?deferred.promise:undefined})
  await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='start').length,0)
  const timestamp=ui.find(n=>n.type==='time')?.props.dateTime
  const refresh=ui.click('刷新角色')
  await ui.settle()
  assert.match(ui.text(),/正在从旧面板导入角色/)
  assert.match(ui.text(),/仍显示上次成功快照/)
  deferred.resolve({status:'failed',error:'LEGACY_CHARACTER_NOT_CONFIGURED'})
  await refresh
  assert.match(ui.text(),/尚未配置旧面板来源/)
  assert.match(ui.text(),/仍显示上次成功快照/)
  assert.match(ui.text(),/冰霜射击/)
  assert.match(JSON.stringify(ui.find(n=>n.type==='summary')),/刷新未完成/)
  assert.equal(ui.find(n=>n.type==='time'),undefined)
  ui.advanceTimers(3000)
  assert.equal(ui.find(n=>n.type==='time')?.props.dateTime,timestamp)
  assert.deepEqual(ui.calls.find(c=>c.action==='refreshLegacyCharacter').data,{})
  assert.deepEqual([...ui.missing],[])
})

test('saved drafts show their revision in the selector', async () => {
  const draft={id:'draft-1',name:'验收草稿',revision:1,stale:false,canUndo:false,baseId:baselineId,origin:'manual',updatedAt:time}
  const ui=mount('zh',{outputs:{listDrafts:{data:[draft]}}})
  await ui.settle(); await ui.click('试构筑')
  assert.match(ui.text(),/验收草稿 · rev1/)
  assert.deepEqual([...ui.missing],[])
})

test('whole-outfit authorization warnings render localized text, not a raw code', async () => {
  const plan={status:'ok',warnings:['CN_TRADE_NOT_AUTHORIZED'],provenance:{baselineId,scenario:'map'},data:{budget:{amount:10,currency:'divine'},recommendation:{kind:'keep',knownCost:0,remaining:10,actions:[]},plans:[],evaluated:0,elapsedMs:0,searched:[{equipmentSlot:'Amulet',available:0,warnings:['CN_TRADE_NOT_AUTHORIZED']}],skippedSlots:['Boots']}}
  const ui=mount('zh',{outputs:{planUpgrades:plan}})
  await ui.settle(); await ui.click('提升'); await ui.click('整套预算方案'); await ui.click('重算整套组合'); await ui.click('整套预算方案'); await ui.settle()
  assert.match(ui.text(),/已完成（有提示）/)
  assert.match(ui.text(),/国服查询未获授权或本地登录态不可用/)
  assert.doesNotMatch(ui.text(),/CN_TRADE_NOT_AUTHORIZED|CN_SEARCH_NOT_COMPLETED/)
  assert.deepEqual([...ui.missing],[])
})

test('a successful refresh of the same build advances the timestamp and marks the snapshot fresh', async () => {
  const snapshot={...baseline,legacyConfigured:true,provenance:{...baseline.provenance,characterSource:'legacy'}}
  const importedAt=time+60_000
  const next={...snapshot,provenance:{...snapshot.provenance,importedAt}}
  const ui=mount('zh',{snapshot,jobResult:async action=>action==='refreshLegacyCharacter'?{result:next}:undefined})
  await ui.settle()
  await ui.click('刷新角色')
  const refreshedSummary=()=>JSON.stringify(ui.find(n=>n.type==='summary'))
  assert.match(refreshedSummary(),/角色已更新/)
  assert.ok(!refreshedSummary().includes('实际导入时间'))
  assert.equal(ui.find(n=>n.type==='time'),undefined)
  assert.ok(ui.find(n=>n.props?.className==='p2c-snapshot-time is-ok'))
  ui.advanceTimers(3000)
  assert.equal(ui.find(n=>n.type==='time')?.props.dateTime,new Date(importedAt).toISOString())
  assert.ok(!refreshedSummary().includes('角色已更新'))
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='角色体检'),undefined)
})

test('English dictionary renders the same registered tabs and a real zero',async()=>{
  const ui=mount('en');await ui.settle()
  assert.ok(ui.keys());assert.match(ui.text(),/Main damage 0/)
  for(const label of ['Learn','Upgrade','Build lab','Craft','Versions & data']) assert.match(ui.text(),new RegExp(label.replace('&','&')))
  assert.deepEqual([...ui.missing],[])
})

test('advanced legacy rune metrics and international search filters route to the structured actions', async () => {
  const ui=mount('en'); await ui.settle()
  await ui.click('Upgrade'); await ui.click('Rune ranking')
  ui.set('Ranking metric','Spirit')
  await ui.click('Run rune ranking')
  assert.equal(ui.calls.find(c=>c.action==='rankRunes')?.data.metric,'Spirit')
  await ui.click('Build lab');await ui.click('International ladder')
  ui.set('Class filter','Monk'); ui.set('Sort by','ehp'); ui.set('Max results','8')
  await ui.click('Search references')
  assert.deepEqual(ui.calls.find(c=>c.action==='ninjaReference')?.data.filter,{kind:'Monk',ascendancy:'',unique:'',preset:'',sort:'ehp',limit:'8'})
  assert.deepEqual([...ui.missing],[])
})

test('pending import warnings stay visible in the persistent panel while acknowledged notes are dropped', async () => {
  const warnings=[
    'Check main skill, combat configuration, and resistance cap/overcap penalty before comparing upgrades.',
    'Shaman-only Bonded rune modifier stripped for non-Shaman character.',
    'Untranslated mod preserved: 伏击使用此武器击中会在击中时',
    'Untranslated mod preserved: 施加等同于所造成伤害 35% 的腐化之血',
    'WeGame API 不导出常驻精魂开关态，请核对已启用光环 (WeGame API does not export persistent Spirit aura toggle states; verify enabled auras).',
    'WeGame GetTalentTree returned null skill_overrides for 7 campaign choice quest reward(s); verify choices on the Config tab: Tattoo of Ngamahu (+5 Str / +5% Fire Res).',
    'WeGame does not export skill weapon-set bindings; assign WS1/WS2/WS3 bindings on the Skills tab.',
    "[#2536] Main skill calibrated to group #9 'Snipe' (statSet=3, DPS 0 -> 81475).",
  ]
  const ui=mount('zh',{snapshot:{...baseline,warnings}}); await ui.settle()
  const snapshot=ui.find(n=>n.props?.className==='p2c-panel-details p2c-snapshot')
  assert.ok(snapshot)
  assert.equal(snapshot.props.open,undefined)
  const pin=ui.find(n=>n.props?.className==='p2c-warning-pin')
  assert.ok(pin)
  const pinJson=JSON.stringify(pin)
  assert.match(pinJson,/需要你核对的信息/)
  assert.match(pinJson,/请核对已启用的光环/)
  assert.match(pinJson,/剧情任务自选奖励/)
  assert.match(pinJson,/WS1\/WS2\/WS3/)
  const text=ui.text()
  assert.match(text,/WeGame 不导出技能武器组绑定，请在技能页分配 WS1\/WS2\/WS3。/)
  assert.doesNotMatch(text,/待核对|未翻译词缀|主技能已校准|伏击使用此武器击中会在击中时|施加等同于所造成伤害 35% 的腐化之血|仅限萨满的绑定符文词缀已移除非萨满角色|Untranslated mod preserved|WeGame does not export skill weapon-set bindings/)
  assert.doesNotMatch(text,/已了解 ·/)
  const snapshotJson=JSON.stringify(snapshot)
  assert.doesNotMatch(snapshotJson,/需要你核对的信息|请核对已启用的光环|已了解|未翻译词缀|主技能已校准/)
  assert.equal(ui.find(n=>n.props?.className==='p2c-known'),undefined)
  assert.deepEqual([...ui.missing],[])
})

test('acknowledging import warnings hides the pin and drops their text from the panel', async () => {
  const warnings = [
    'WeGame API 不导出常驻精魂开关态，请核对已启用光环 (WeGame API does not export persistent Spirit aura toggle states; verify enabled auras).',
    'WeGame GetTalentTree returned null skill_overrides for 7 campaign choice quest reward(s); verify choices on the Config tab.',
    'WeGame does not export skill weapon-set bindings; assign WS1/WS2/WS3 bindings on the Skills tab.',
  ]
  const ui = mount('zh', {
    snapshot: { ...baseline, warnings },
    jobResult: async action => action === 'acknowledgeWarnings' ? { result: { ...baseline, warnings, acknowledgedWarnings: warnings } } : undefined,
  })
  await ui.settle()
  assert.ok(ui.find(n => n.props?.className === 'p2c-warning-pin'))
  assert.match(ui.text(), /需要你核对的信息/)
  assert.match(ui.text(), /请核对已启用的光环/)
  await ui.click('已了解，隐藏')
  const call = ui.calls.findLast(c => c.action === 'acknowledgeWarnings')
  assert.deepEqual(call.data.warnings, warnings)
  assert.equal(ui.find(n => n.props?.className === 'p2c-warning-pin'), undefined)
  assert.doesNotMatch(ui.text(), /需要你核对的信息|请核对已启用的光环|剧情任务自选奖励|WS1\/WS2\/WS3|待核对|已了解/)
  const snapshot = ui.find(n => n.props?.className === 'p2c-panel-details p2c-snapshot')
  assert.ok(snapshot)
  assert.doesNotMatch(JSON.stringify(snapshot), /需要你核对的信息|请核对已启用的光环|已了解/)
  assert.deepEqual([...ui.missing], [])
})

test('the character sheet mirrors the in-game panel from the full summary', async () => {
  const sheet = {
    ...baseline,
    data: {
      ...baseline.data,
      card: { ...baseline.data.card, values: { ...baseline.data.card.values, dps: 89387.448 } },
      coreStats: { Life: 1027, EnergyShield: 113, Mana: 564, Spirit: 131, SpiritUnreserved: 71, Armour: 202, Evasion: 1339, EvadeChance: 13, EffectiveBlockChance: 0, FireResist: 70, ColdResist: 13, LightningResist: -1, ChaosResist: 0, Str: 35, Dex: 111, Int: 75, TotalEHP: 1629.7 },
      defence: { TotalEHP: 1629.7, Life: 1027, LifeUnreserved: 1027, Mana: 564, ManaUnreserved: 564, Spirit: 131, SpiritUnreserved: 71, EnergyShield: 113, Armour: 202, Evasion: 1339, EvadeChance: 13, EffectiveBlockChance: 0, PhysicalMaximumHitTaken: 1261, FireMaximumHitTaken: 3712, ColdMaximumHitTaken: 1361, LightningMaximumHitTaken: 1213, ChaosMaximumHitTaken: 1169, LifeRegenRecovery: 0, ManaRegenRecovery: 30.5 },
      offence: { TotalDPS: 89387.448, AverageDamage: 100599.52, Speed: 0.87975, CritChance: 4.85, CritMultiplier: 2.14, HitChance: 97, ManaCost: 0 },
    },
    corrections: { alreadyPresent: 10, applied: 7 },
  }
  const ui = mount('zh', { snapshot: sheet })
  await ui.settle()
  const panelNode = ui.find(n => n.props?.className === 'p2c-card p2c-hero p2c-charbar')
  assert.ok(panelNode)
  const text = ui.text()
  for (const expected of ['1,027', '564', '131', '202', '1,339', '13%', '89,387.45', '4.85%']) {
    assert.ok(text.includes(expected), `missing ${expected}`)
  }
  assert.match(text, /护甲/)
  assert.match(text, /角色快照/)
  assert.doesNotMatch(text, /更多数值与版本|角色体检|精魂核算/)
  assert.doesNotMatch(text, /更多数值/)
  assert.doesNotMatch(text, /资源与回复|最大承受伤害|未保留生命|30\.5|1,261|3,712/)
  assert.equal(ui.find(n => n.props?.className === 'p2c-panel-details p2c-more-stats'), undefined)
  const blocks = ui.find(n => n.props?.className === 'p2c-panel-blocks')
  assert.ok(blocks)
  assert.equal(blocks.children.length, 2)
  const hasDetails = node => Boolean(node && typeof node === 'object') && (node.type === 'details' || (Array.isArray(node.children) && node.children.some(hasDetails)))
  assert.equal(hasDetails(blocks), false)
  assert.doesNotMatch(JSON.stringify(blocks), /资源与回复/)
  assert.doesNotMatch(JSON.stringify(blocks), /最大承受伤害/)
  const leftJson = JSON.stringify(blocks.children[0]), rightJson = JSON.stringify(blocks.children[1])
  assert.match(leftJson, /主技能/)
  assert.match(leftJson, /主伤害/)
  assert.match(leftJson, /攻击/)
  assert.match(leftJson, /平均伤害/)
  assert.match(leftJson, /p2c-text-grid/)
  assert.doesNotMatch(leftJson, /资源与回复|最大承受伤害|未保留生命|30\.5/)
  assert.doesNotMatch(leftJson, /防御|最大承受伤害|护甲|闪避|格挡|火抗|可用精魂|力量/)
  assert.match(rightJson, /护甲/)
  assert.match(rightJson, /闪避/)
  assert.match(rightJson, /格挡/)
  assert.match(rightJson, /p2c-sheet-grid p2c-grid-3/)
  assert.match(rightJson, /p2c-tone-armour/)
  assert.match(rightJson, /p2c-tone-evasion/)
  assert.match(rightJson, /p2c-tone-block/)
  assert.match(rightJson, /防御/)
  assert.match(rightJson, /有效生命/)
  assert.match(rightJson, /偏斜值/)
  assert.match(rightJson, /p2c-text-grid/)
  assert.doesNotMatch(rightJson, /资源与回复|最大承受伤害|1,261|3,712|未保留生命|30\.5/)
  assert.doesNotMatch(rightJson, /攻击|平均伤害|主伤害|资源与回复|可用精魂|力量/)
  const top = ui.find(n => n.props?.className === 'p2c-panel-top')
  assert.ok(top)
  assert.equal(top.children.length, 3)
  assert.equal(hasDetails(top), false)
  const topJson = JSON.stringify(top)
  assert.match(topJson, /p2c-sheet-grid/)
  assert.match(topJson, /p2c-panel-chips p2c-resists/)
  assert.doesNotMatch(topJson, /p2c-panel-boxes/)
  const resistsRow = top.children[1]
  const fireChip = resistsRow.children.find(n => String(n.props?.className).includes('p2c-tone-fire'))
  assert.ok(fireChip)
  assert.match(String(fireChip.props.className), /is-gap/)
  const coldChip = resistsRow.children.find(n => String(n.props?.className).includes('p2c-tone-cold'))
  assert.ok(coldChip)
  assert.match(String(coldChip.props.className), /is-low/)
  const chaosChip = resistsRow.children.find(n => String(n.props?.className).includes('p2c-tone-chaos'))
  assert.ok(chaosChip)
  assert.doesNotMatch(String(chaosChip.props.className), /is-gap/)
  assert.match(topJson, /p2c-panel-chips p2c-stats-row/)
  for (const label of ['可用精魂', '力量', '敏捷', '智慧']) assert.ok(topJson.includes(label), `top missing ${label}`)
  assert.ok(topJson.indexOf('力量') >= 0 && topJson.indexOf('力量') < topJson.indexOf('智慧'))
  assert.ok(topJson.indexOf('智慧') < topJson.indexOf('敏捷'))
  assert.ok(topJson.indexOf('敏捷') < topJson.indexOf('可用精魂'))
  const leftTopJson = JSON.stringify(blocks.children[0].children[0])
  assert.ok(leftTopJson.indexOf('主伤害') >= 0 && leftTopJson.indexOf('主伤害') < leftTopJson.indexOf('主技能'))
  assert.match(leftJson, /p2c-sheet-block p2c-module/)
  assert.match(rightJson, /p2c-sheet-block p2c-module/)
  assert.match(rightJson, /p2c-text-grid p2c-text-grid-single/)
  assert.match(rightJson, /p2c-sheet-tile-pct/)
  for (const label of ['生命', '能量护盾', '魔力', '精魂', '火抗', '冰抗', '电抗', '混沌抗性']) assert.ok(topJson.includes(label), `top missing ${label}`)
  const portrait = ui.find(n => n.type === 'img')
  assert.ok(portrait)
  assert.match(String(portrait.props.src), /^data:image\/webp;base64,/)
  assert.match(JSON.stringify(panelNode), /p2c-tone-skill/)
  const snapshotNode = ui.find(n => n.props?.className === 'p2c-panel-details p2c-snapshot')
  assert.ok(snapshotNode)
  assert.equal(snapshotNode.props.open, undefined)
  const snapshotGrid = ui.find(n => n.props?.className === 'p2c-grid p2c-snapshot-grid')
  assert.ok(snapshotGrid)
  assert.equal(snapshotGrid.children.length, 11)
  const snapshotGridJson = JSON.stringify(snapshotGrid)
  for (const label of ['国服', '赛季', '游戏补丁', '规则数据', '计算引擎', '模拟场景', '实际导入时间', '查询时间', '角色快照', '导入已含校正项', '本次新增校正项']) assert.ok(snapshotGridJson.includes(label), `snapshot grid missing ${label}`)
  assert.ok(snapshotGridJson.indexOf('实际导入时间') < snapshotGridJson.indexOf('角色快照'))
  assert.ok(snapshotGridJson.indexOf('角色快照') < snapshotGridJson.indexOf('导入已含校正项'))
  assert.ok(snapshotGridJson.indexOf('导入已含校正项') < snapshotGridJson.indexOf('本次新增校正项'))
  assert.match(JSON.stringify(snapshotGrid.children[9]), /导入已含校正项[\s\S]*10/)
  assert.match(JSON.stringify(snapshotGrid.children[10]), /本次新增校正项[\s\S]*7/)
  const countDetails = node => !node || typeof node !== 'object' ? 0 : (node.type === 'details' ? 1 : 0) + (node.children || []).reduce((sum, child) => sum + countDetails(child), 0)
  assert.equal(countDetails(snapshotNode), 1)
  assert.equal(ui.find(n => n.props?.className === 'p2c-sheet'), undefined)
  const header = ui.find(n => n.type === 'header')
  assert.ok(header)
  assert.match(JSON.stringify(header), /1,027/)
  const headerJson = JSON.stringify(header)
  assert.doesNotMatch(headerJson, /资源与回复|最大承受伤害|未保留生命/)
  assert.match(headerJson, /防御/)
  assert.match(headerJson, /有效生命/)
  assert.match(headerJson, /攻击/)
  assert.match(headerJson, /平均伤害/)
  const snapshotJson = JSON.stringify(snapshotNode)
  assert.match(snapshotJson, /来源：已有快照|实际导入时间/)
  assert.doesNotMatch(snapshotJson, /资源与回复|防御|攻击|最大承受伤害|1,261|3,712/)
  const nav = ui.find(n => n.type === 'nav')
  assert.deepEqual(nav.children.map(child => child.children[0]), ['学习', '提升', '试构筑', '做装备'])
  const style = ui.find(n => n.type === 'style')
  assert.ok(style)
  assert.doesNotMatch(String(style.children[0]), /\.p2c-head\{[^}]*overflow-y:auto/)
  assert.match(String(style.children[0]), /grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/)
  assert.match(String(style.children[0]), /\.p2c-snapshot-time\.is-ok\{[^}]*color:var\(--p2c-ok\)/);
  assert.match(String(style.children[0]), /\.p2c-snapshot-time\.is-error\{[^}]*color:var\(--p2c-warn\)/);
  assert.match(String(style.children[0]), /\.p2c-snapshot-time\{[^}]*margin-inline-start:auto/)
  assert.match(String(style.children[0]), /\.p2c-tone-life\{/)
  assert.match(String(style.children[0]), /\.p2c-panel-chips\.p2c-resists\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)/)
  assert.match(String(style.children[0]), /\.p2c-panel-top\{display:flex/)
  assert.match(String(style.children[0]), /\.p2c-panel-block \.p2c-stats\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips\.p2c-resists\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-top\{[^}]*border:1px solid var\(--p2c-edge\);border-radius:11px;overflow:hidden/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-sheet-grid\{border:0;border-radius:0;background:transparent\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-block>\.p2c-stats,\.p2c-panel-block>\.p2c-sheet-grid\{height:48px\}/)
  assert.match(String(style.children[0]), /\.p2c-sheet-tile-pct\{/)
  assert.match(String(style.children[0]), /\.p2c-panel-blocks\{[^}]*grid-template-columns:minmax\(0,1fr\) minmax\(0,1fr\)/)
  assert.match(String(style.children[0]), /\.p2c-panel-blocks\{[^}]*align-items:stretch/)
  assert.match(String(style.children[0]), /\.p2c-panel-block>\.p2c-sheet-block\{[^}]*flex:1 1 auto\}/)
  assert.match(String(style.children[0]), /\.p2c-text-grid\{display:grid;grid-template-columns:repeat\(2,minmax\(0,1fr\)\)/)
  assert.match(String(style.children[0]), /\.p2c-text-grid\.p2c-text-grid-single\{grid-template-columns:minmax\(0,1fr\)\}/)
  assert.doesNotMatch(String(style.children[0]), /\.p2c-panel-chips\.p2c-panel-boxes/)
  assert.match(String(style.children[0]), /\.p2c-module\{display:flex;flex-direction:column;gap:4px/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips\.p2c-stats-row\{display:grid;grid-template-columns:repeat\(4,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips \.p2c-chip:hover\{background:var\(--p2c-wash-strong\)\}/)
  assert.match(String(style.children[0]), /--p2c-c-armour:#8d9a86;--p2c-c-evasion:#8a9c88;--p2c-c-block:#9a9384;--p2c-c-fire:#c0806a;--p2c-c-cold:#7e9bb5;--p2c-c-lightning:#b5a05f;--p2c-c-chaos:#9a7fa6/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips\.p2c-resists \.p2c-chip\.is-gap\{background:color-mix\(in srgb,var\(--p2c-warn\) 12%,transparent\)\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips\.p2c-resists \.p2c-chip\.is-low\{background:color-mix\(in srgb,var\(--p2c-danger\) 10%,transparent\)\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips\.p2c-resists \.p2c-chip\.is-gap \.p2c-chip-label,\.p2c-panel-top \.p2c-panel-chips\.p2c-resists \.p2c-chip\.is-low \.p2c-chip-label\{color:var\(--p2c-ink\)\}/)
  assert.match(String(style.children[0]), /\.p2c-panel-top \.p2c-panel-chips\.p2c-resists \.p2c-chip\.is-gap::before,\.p2c-panel-top \.p2c-panel-chips\.p2c-resists \.p2c-chip\.is-low::before\{background-color:color-mix\(in srgb,var\(--p2c-tone,var\(--p2c-muted\)\) 78%,var\(--p2c-ink\)\)\}/)
  assert.doesNotMatch(String(style.children[0]), /p2c-sheet-grid\.p2c-grid-3 \.p2c-sheet-tile-value\{color:color-mix/)
  assert.doesNotMatch(String(style.children[0]), /\.p2c-module-chips/)
  assert.match(String(style.children[0]), /\.p2c-sheet-grid\.p2c-grid-3\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /\.p2c-snapshot-grid\{grid-template-columns:repeat\(6,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /\.p2c-snapshot-grid\{grid-template-columns:repeat\(3,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /\.p2c-snapshot-grid\{grid-template-columns:repeat\(2,minmax\(0,1fr\)\)\}/)
  assert.match(String(style.children[0]), /@container \(max-width:560px\)\{/)
  assert.doesNotMatch(String(style.children[0]), /\.p2c-more-grid\{/)
  assert.equal(ui.find(n => n.props?.className === 'p2c-sheet-grid p2c-sheet-3'), undefined)
  assert.deepEqual([...ui.missing], [])
})
test('ground lookup headlines prefer Simplified Chinese titles and names', async () => {
  const lookup = { data: {
    ok: true, game: 'poe2', patch: '1.0.0', activeEnginePatch: '1.0',
    queries: ['冰冻'], inputQueryCount: 1, queryCount: 1, hitQueryCount: 1, missQueryCount: 0,
    cards: [{ slug: 'shock_chill_freeze_electrocute_thresholds', title: 'Shock (20% Base), Chill (30-50%), Freeze & Electrocute Buildup Thresholds', titleZh: '感电（20% 基础）、冰缓（30%–50%）、冰冻与触电的累积门槛' }],
    referenceEntries: [{ name: 'Freeze', nameZh: '冰凍', nameZhCn: '冰冻' }, { name: 'Freeze Threshold', nameZh: '冰凍門檻', nameZhCn: '冰冻门槛' }],
  } }
  const ui = mount('zh', { outputs: { lookup } })
  await ui.settle()
  ui.set('关键词', '冰冻')
  await ui.click('执行')
  assert.ok(ui.calls.some(call => call.action === 'lookup' && call.data.kind === 'ground' && call.data.query === '冰冻'))
  const list = ui.find(n => n.type === 'ul')
  assert.ok(list)
  const headlines = list.children.map(item => item.type === 'li' ? item.children[0] : item)
  assert.deepEqual(headlines, ['冰冻', '感电（20% 基础）、冰缓（30%–50%）、冰冻与触电的累积门槛', '冰冻', '冰冻门槛'])
  assert.doesNotMatch(headlines.join('|'), /Shock|冰凍/)
  const grid = ui.find(n => n.props?.className === 'p2c-grid' && JSON.stringify(n).includes('引擎生效补丁'))
  assert.ok(grid)
  const labels = grid.children.map(item => item.children[0].children[0])
  assert.deepEqual(labels, ['游戏补丁', '引擎生效补丁', '输入查询数', '查询数', '命中查询数', '未命中查询数'])
  assert.ok(ui.keys())
  assert.deepEqual([...ui.missing], [])
})

test('versions update all runs updatable sources and shows localized diagnostics', async () => {
  const check = { pobCli:{status:'update-available',current:'0.2.13',latest:'0.2.17',sourceKey:'verSourcePobCli'}, engine:{status:'update-available',current:'0.26.0+dev.abc',latest:'poe2-v0.2.17',dataVersion:'data-30',treeVersion:'1_0',sourceKey:'verSourceEngine'}, poeBrain:{status:'update-available',current:'0.7.1',latest:'0.9.0',sourceKey:'verSourceBrainPypi'}, rules:{status:'info',current:'data-30',latestTree:'1_0',checkedAt:time,sourceKey:'verSourceRules'} }
  const after = { ...check, pobCli:{status:'current',current:'0.2.17',latest:'0.2.17',sourceKey:'verSourcePobCli'}, poeBrain:{status:'current',current:'0.9.0',latest:'0.9.0',sourceKey:'verSourceBrainPypi'} }
  const ui = mount('zh',{outputs:{checkVersions:{data:check},updateSources:{data:{ranAt:time,items:[{key:'pobCli',status:'updated',from:'0.2.13',to:'0.2.17'},{key:'engine',status:'failed',from:'0.26.0+dev.abc',to:'poe2-v0.2.17',code:'UPDATE_ENGINE_FAILED',message:'state degraded_network_error'},{key:'poeBrain',status:'skipped',from:'0.7.1',to:'0.9.0',code:'UPDATE_SOURCE_UNVERIFIED'}],check:after}}}})
  await ui.settle()
  await ui.click('版本与数据')
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='全部更新')?.props.disabled,true)
  assert.match(ui.text(),/先检查一次版本/)
  await ui.click('重新检查各来源')
  assert.equal(ui.find(n=>n.type==='button'&&n.children[0]==='全部更新')?.props.disabled,false)
  await ui.click('全部更新')
  assert.ok(ui.calls.some(call=>call.action==='updateSources'))
  assert.match(ui.text(),/更新结果/)
  assert.match(ui.text(),/已更新 · 0\.2\.17/)
  assert.match(ui.text(),/更新失败 · 引擎更新未完成。/)
  assert.match(ui.text(),/未核验，已跳过/)
  assert.match(ui.text(),/部分来源更新失败/)
  assert.match(ui.text(),/state degraded_network_error/)
  assert.match(ui.text(),/已与来源匹配/)
  assert.ok(ui.find(n=>n.type==='span'&&n.children[0]==='说明'&&String(n.props?.className||'').includes('p2c-pill')))
  assert.deepEqual([...ui.missing],[])
})

test('header shows the CN season and prefers the ascendancy portrait', async () => {
  const acolyte = {
    ...baseline,
    provenance: { ...baseline.provenance, gamePatch: '1.0.0' },
    data: {
      ...baseline.data,
      card: { ...baseline.data.card, build: { ...baseline.data.card.build, className: 'Monk', classNameZh: '武僧', ascendClassName: 'Acolyte of Chayula', ascendClassNameZh: '夏乌拉追随者', level: 70 } },
    },
  }
  const ui = mount('zh', { snapshot: acolyte })
  await ui.settle()
  const seasonChip = ui.find(n => n.props?.className === 'p2c-hero-season')
  assert.ok(seasonChip)
  assert.match(JSON.stringify(seasonChip), /赛季/)
  assert.match(JSON.stringify(seasonChip), /瓦尔克拉斯征服者/)
  assert.match(JSON.stringify(seasonChip), /p2c-hero-season-label/)
  const ascImg = ui.find(n => n.type === 'img')
  assert.ok(ascImg)
  assert.match(String(ascImg.props.src), /^data:image\/webp;base64,/)
  const avatarBytes = Buffer.from(String(ascImg.props.src).split(',')[1], 'base64')
  assert.equal(avatarBytes.length, 4082)
  assert.equal(createHash('sha256').update(avatarBytes).digest('hex'), '94b3661705bb5056045edb4812a579bb14936dc7d0405c0efc6b21cfcd8519f3')
  assert.equal(avatarBytes.subarray(0, 4).toString('ascii'), 'RIFF')
  const seasonHits = (ui.text().match(/瓦尔克拉斯征服者/g) || []).length
  assert.ok(seasonHits >= 2, `season name should also appear in the snapshot grid, found ${seasonHits}`)
  const style = ui.find(n => n.type === 'style')
  assert.match(String(style.children[0]), /\.p2c-hero-season\{[^}]*border:1px solid var\(--p2c-accent-line\)/)
  assert.match(String(style.children[0]), /\.p2c-hero-season-label\{/)
  const plainSnapshot = { ...acolyte, data: { ...acolyte.data, card: { ...acolyte.data.card, build: { ...acolyte.data.card.build, ascendClassName: undefined, ascendClassNameZh: undefined } } } }
  const plain = mount('zh', { snapshot: plainSnapshot })
  await plain.settle()
  const plainImg = plain.find(n => n.type === 'img')
  assert.ok(plainImg)
  assert.match(String(plainImg.props.src), /^data:image\/webp;base64,/)
  assert.notEqual(plainImg.props.src, ascImg.props.src)
  const named = mount('zh', { snapshot: { ...acolyte, provenance: { ...acolyte.provenance, league: 'TestLeague' } } })
  await named.settle()
  assert.match(JSON.stringify(named.find(n => n.props?.className === 'p2c-hero-season')), /TestLeague/)
  const en = mount('en', { snapshot: acolyte })
  await en.settle()
  assert.match(JSON.stringify(en.find(n => n.props?.className === 'p2c-hero-season')), /Conquerors of Wraeclast/)
  for (const mounted of [ui, plain, named, en]) assert.deepEqual([...mounted.missing], [])
})

test('quest reward picker submits selected choices and refreshes the current snapshot', async () => {
  const TAWHOAS = "questAct 4Halls Of The DeadTawhoa's Test"
  const GODDESS = 'questAct 4Abandoned PrisonGoddess of Justice'
  const previous = { [TAWHOAS]: '+5% to Lightning Resistance', [GODDESS]: '30% increased Life Recovery from Flasks' }
  const chosen = { [TAWHOAS]: '+5 to Dexterity', [GODDESS]: '30% increased Mana Recovery from Flasks' }
  const snapshot = { ...baseline, questRewards: previous, corrections: { alreadyPresent: 2, applied: 1 } }
  const next = { ...snapshot, questRewards: chosen, provenance: { ...snapshot.provenance, importedAt: time + 1 } }
  const ui = mount('zh', { snapshot, jobResult: async action => action === 'applyQuestRewards' ? { result: next } : undefined })
  await ui.settle()
  const hero = ui.find(n => n.type === 'section' && String(n.props?.className || '').includes('p2c-charbar'))
  assert.ok(hero.children.some(n => n?.props?.className === 'p2c-charbar-body'))
  assert.ok(!ui.find(n => n?.props?.className === 'p2c-hero-main').children.some(n => n?.props?.className === 'p2c-charbar-body'))
  assert.match(code, /\.p2c-modal-backdrop\{[^}]*background:rgb\(0 0 0 \/ 55%\)/)
  assert.match(code, /\.p2c-quests \.p2c-field:last-child:nth-child\(odd\)\{grid-column:1\/-1\}/)
  assert.ok(ui.keys())
  assert.deepEqual([...ui.missing], [])
  assert.match(ui.text(), /任务奖励/)
  assert.equal(ui.find(n => n.props?.className === 'p2c-modal p2c-quests'), undefined)
  await ui.click('任务奖励')
  assert.equal(ui.find(n => n.props?.className === 'p2c-modal p2c-quests')?.props.role, 'dialog')
  assert.match(ui.text(), /2\/7/)
  assert.match(ui.text(), /第四章 · 塔赫亚的考验/)
  assert.match(ui.text(), /未设置/)
  await ui.set('第四章 · 塔赫亚的考验', '+5 to Dexterity')
  await ui.set('第四章 · 正义女神', '30% increased Mana Recovery from Flasks')
  await ui.click('应用并重算')
  const posted = ui.calls.filter(call => call.op === 'start' && call.action === 'applyQuestRewards')
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0].data, { choices: chosen })
  assert.equal(ui.find(n => n.props?.className === 'p2c-modal p2c-quests'), undefined)
  assert.equal(ui.find(n => n.props?.className === 'p2c-btn p2c-quest-open')?.props['data-count'], '2/7')
  await ui.click('任务奖励')
  assert.match(ui.text(), /2\/7/)
  assert.ok(ui.find(n => n.type === 'select' && n.props.value === '+5 to Dexterity'))
  const en = mount('en', { snapshot })
  await en.settle()
  assert.ok(en.keys())
  assert.deepEqual([...en.missing], [])
  await en.click('Quest rewards')
  assert.match(en.text(), /Quest rewards/)
  assert.match(en.text(), /Act 4 · Tawhoa's Test/)
  assert.match(en.text(), /Not set/)
})

test('main skill opens a switch menu and posts the selected skill group', async () => {
  const skills = [
    { index: 9, name: '狙击', nameEn: 'Snipe', main: true },
    { index: 10, name: '冰霜射击', nameEn: 'Ice Shot', main: false },
    { index: 13, name: '荆棘', nameEn: 'Thorns', main: false },
  ]
  const nextSkills = skills.map(item => ({ ...item, main: item.index === 10 }))
  const snapshot = { ...baseline, skills, data: { ...baseline.data, card: { ...baseline.data.card, selectedSkill: '狙击', selectedSkillId: 'SnipePlayer' } } }
  const switched = {
    ...snapshot,
    provenance: { ...snapshot.provenance, baselineId: 'b'.repeat(64) },
    data: { ...snapshot.data, card: { ...snapshot.data.card, selectedSkill: '冰霜射击', selectedSkillId: 'IceShotPlayer', values: { ...snapshot.data.card.values, dps: 10953.25 } } },
    skills: nextSkills,
  }
  assert.match(code, /\.p2c-skill-list\{display:flex/)
  assert.match(code, /\.p2c-skill-item\.is-active\{border-color:var\(--p2c-accent-line\)/)
  const ui = mount('zh', { snapshot, jobResult: async action => action === 'selectSkill' ? { result: switched } : undefined })
  await ui.settle()
  assert.ok(ui.keys())
  assert.deepEqual([...ui.missing], [])
  assert.match(ui.text(), /主技能/)
  assert.equal(ui.find(n => n.props?.className === 'p2c-modal p2c-skill-modal'), undefined)
  await ui.click('主技能 狙击')
  assert.equal(ui.find(n => n.props?.className === 'p2c-modal p2c-skill-modal')?.props.role, 'dialog')
  assert.match(ui.text(), /切换主技能/)
  assert.match(ui.text(), /当前/)
  assert.ok(ui.find(n => n.type === 'button' && String(n.props?.className || '').includes('p2c-skill-item') && n.props?.['aria-current'] === 'true' && n.children?.[0]?.children?.[0] === '狙击'))
  await ui.click('冰霜射击')
  const posted = ui.calls.filter(call => call.op === 'start' && call.action === 'selectSkill')
  assert.equal(posted.length, 1)
  assert.deepEqual(posted[0].data, { baselineId, groupIndex: 10 })
  assert.equal(ui.find(n => n.props?.className === 'p2c-modal p2c-skill-modal'), undefined)
  assert.match(ui.text(), /主技能\s+冰霜射击/)
  await ui.click('主技能 冰霜射击')
  assert.ok(ui.find(n => n.type === 'button' && String(n.props?.className || '').includes('p2c-skill-item') && n.props?.['aria-current'] === 'true' && n.children?.[0]?.children?.[0] === '冰霜射击'))

  const lazy = mount('zh', { jobResult: async action => action === 'listSkills' ? { result: { ...baseline, skills } } : undefined })
  await lazy.settle()
  await lazy.click('主技能 冰霜射击')
  const listed = lazy.calls.filter(call => call.op === 'start' && call.action === 'listSkills')
  assert.equal(listed.length, 1)
  assert.deepEqual(listed[0].data, { baselineId })
  assert.match(lazy.text(), /切换主技能/)
  assert.match(lazy.text(), /狙击/)
  assert.ok(lazy.find(n => n.type === 'button' && String(n.props?.className || '').includes('p2c-skill-item') && n.props?.['aria-current'] === 'true' && n.children?.[0]?.children?.[0] === '狙击'))
  await lazy.click('狙击 当前')
  assert.equal(lazy.calls.filter(call => call.op === 'start' && call.action === 'selectSkill').length, 0)
  assert.equal(lazy.find(n => n.props?.className === 'p2c-modal p2c-skill-modal'), undefined)

  const en = mount('en', { snapshot })
  await en.settle()
  assert.ok(en.keys())
  assert.deepEqual([...en.missing], [])
  await en.click('Main skill 狙击')
  assert.match(en.text(), /Switch main skill/)
  assert.match(en.text(), /Current/)
})
test('each working tab opens with a page heading, hint and empty result state', async () => {
  const ui = mount('zh'); await ui.settle()
  assert.ok(ui.find(n => n.props?.className === 'p2c-stack p2c-page'))
  assert.match(ui.text(), /查规则数据、解析物品或模拟辅助收益/)
  assert.match(ui.text(), /填好条件并执行后，结果会显示在这里/)
  await ui.click('解析物品')
  assert.match(ui.text(), /粘贴游戏内复制的完整物品文本/)
  await ui.click('提升')
  assert.match(ui.text(), /找装备、算整套预算或查符文排行/)
  assert.match(ui.text(), /先选部位和查找方式/)
  assert.match(ui.text(), /还没有市集结果/)
  const filters = ui.find(n => n.type === 'details' && n.children?.some(c => c?.type === 'summary' && String(c.children?.[0]) === '筛选与预算（可选）'))
  assert.ok(filters)
  await ui.click('整套预算方案')
  assert.match(ui.text(), /设置预算后点击「重算整套组合」/)
  await ui.click('符文排行')
  assert.match(ui.text(), /尚未运行符文排行/)
  await ui.click('试构筑')
  assert.match(ui.text(), /保存、编辑并对比草稿/)
  assert.match(ui.text(), /选择已有草稿或新建草稿/)
  await ui.click('国际服榜单')
  assert.match(ui.text(), /输入关键词检索参考，或粘贴公开角色链接/)
  await ui.click('做装备')
  assert.match(ui.text(), /描述目标或粘贴物品/)
  assert.match(ui.text(), /填好目标和物品后，点「求解当前路线」查看步骤/)
  assert.deepEqual([...ui.missing], [])
})

test('market results expose a prominent CN buy button without faking a listing link', async () => {
  const ui = mount('zh'); await ui.settle(); await ui.click('提升')
  await ui.click('搜索国服市集')
  const buy = ui.find(n => n.type === 'a' && String(n.props?.className || '').includes('p2c-buy'))
  assert.ok(buy)
  assert.equal(buy.props.href, link.url)
  assert.equal(buy.props.target, '_blank')
  assert.equal(buy.props.rel, 'noopener noreferrer')
  assert.match(ui.text(), /去国服市集购买/)
  assert.match(ui.text(), /打开国服官方市集的同条件搜索/)
  assert.match(ui.text(), /面板不会下单或私聊/)
  assert.doesNotMatch(ui.text(), /查看此挂牌/)
  assert.ok(ui.find(n => String(n.props?.className || '') === 'p2c-offer-actions'))
  assert.match(code, /\.p2c-link\.p2c-buy\{/)
  const en = mount('en'); await en.settle(); await en.click('Upgrade'); await en.click('Search CN market')
  assert.ok(en.keys())
  assert.deepEqual([...en.missing], [])
  assert.match(en.text(), /Buy on CN market/)
  assert.match(en.text(), /never orders or messages sellers/)
})

test('saved drafts open in a dialog and change type and slot share a row', async () => {
  const draft={id:'draft-1',name:'验收草稿',revision:1,stale:false,canUndo:false,baseId:baselineId,origin:'manual',updatedAt:time}
  const second={id:'draft-2',name:'第二起草',revision:2,stale:true,canUndo:true,baseId:baselineId,origin:'manual',updatedAt:time}
  const ui=mount('zh',{outputs:{listDrafts:{data:[draft,second]}}})
  await ui.settle(); await ui.click('试构筑')
  assert.equal(ui.find(n=>String(n.props?.className||'').includes('p2c-draft-modal')),undefined)
  assert.ok(ui.find(n=>String(n.props?.className||'')==='p2c-draft-bar'))
  assert.match(ui.text(),/验收草稿 · rev1/)
  await ui.click('已保存草稿 (2)')
  assert.ok(ui.find(n=>n.type==='div'&&String(n.props?.className||'').includes('p2c-draft-modal')))
  assert.match(ui.text(),/第二起草/)
  const item=ui.find(n=>n.type==='button'&&String(n.props?.className||'').includes('p2c-draft-item')&&String(n.children?.[0]?.children?.[0]||'')==='第二起草')
  assert.ok(item)
  item.props.onClick(); await ui.settle()
  assert.equal(ui.find(n=>String(n.props?.className||'').includes('p2c-draft-modal')),undefined)
  assert.match(ui.text(),/第二起草 · rev2/)
  await ui.click('已保存草稿 (2)')
  await ui.click('关闭')
  assert.equal(ui.find(n=>String(n.props?.className||'').includes('p2c-draft-modal')),undefined)
  const split=ui.find(n=>n.type==='div'&&String(n.props?.className||'')==='p2c-split'&&(n.children||[]).filter(Boolean).length===2&&String(n.children[0]?.children?.[0]?.children?.[0]||'')==='修改类型'&&String(n.children[1]?.children?.[0]?.children?.[0]||'')==='部位')
  assert.ok(split)
  assert.match(ui.text(),/刷图＝普通敌人/)
  assert.match(ui.text(),/82 级巅峰 Boss/)
  assert.deepEqual([...ui.missing],[])
})

test('sidebar hydrates the shared AI workspace candidates and latest results', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const shared={revision:3,baselineId,pool:[offer],crafts:[],results:{findGear:{status:'ok',data:{offers:[offer],search:link,fetched:1,live:true},warnings:[],provenance:{baselineId,league:'TestLeague',queriedAt:time,realm:'cn'}},lookup:{status:'ok',data:{title:'灵体',hits:[{name:'灵体'}]},warnings:[],provenance:{baselineId}}}}
  const ui=mount('zh',{snapshot:{...baseline,workspace:shared}})
  await ui.settle()
  assert.match(ui.text(),/灵体/)
  await ui.click('提升')
  assert.match(ui.text(),/Stellar/)
  await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  assert.match(ui.text(),/已选/)
  assert.deepEqual([...ui.missing],[])
})

test('whole outfit results show a preset plan and preview gains in the header stats', async () => {
  const metrics={
    dps:{before:5000,after:5500,delta:500,percent:10},
    ehp:{before:1600,after:1800,delta:200,percent:12.5},
    life:{before:1000,after:1100,delta:100,percent:10},
    es:{before:100,after:120,delta:20,percent:20},
    spiritTotal:{before:130,after:130,delta:0,percent:null},
    spirit:{before:70,after:80,delta:10,percent:14.29},
  }
  const preset={kind:'buy',budgetFit:'within',knownCost:3,craftReserve:0,remaining:7,remainingAfterReserve:7,result:{comparable:true,metrics},actions:[{id:'offer-1',kind:'buy',slot:'Amulet',name:'Stellar',price:{amount:3,currency:'divine'},marketLink:link}]}
  const plan={status:'ok',provenance:{baselineId,scenario:'map'},data:{budget:{amount:10,currency:'divine'},recommendation:preset,plans:[preset],evaluated:1,elapsedMs:10}}
  const snapshot={...baseline,data:{...baseline.data,card:{...baseline.data.card,values:{dps:5000,spirit:70,spiritTotal:130,life:1000,es:100,ehp:1600}},coreStats:{Life:1000,EnergyShield:100,Mana:500,Spirit:130,SpiritUnreserved:70}}}
  const ui=mount('zh',{snapshot,outputs:{planUpgrades:plan}})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案'); await ui.click('重算整套组合'); await ui.click('整套预算方案'); await ui.settle()
  const text=ui.text()
  assert.ok(ui.find(n=>n.type==='h3'&&n.children?.[0]==='预设方案'))
  assert.match(text,/根据本次整套预算试算预选的换装方案/)
  assert.match(text,/→ 1,100 \(\+10%\)/)
  assert.match(text,/→ 120 \(\+20%\)/)
  assert.match(text,/→ 5,500 \(\+10%\)/)
  assert.match(text,/→ 1,800 \(\+12\.5%\)/)
  assert.match(text,/预设方案 主伤害 \+10% · 有效生命 \+12\.5%/)
  assert.match(text,/Stellar/)
  assert.ok(ui.find(n=>n.type==='a'&&n.props.href===link.url&&String(n.props.className||'').includes('p2c-buy')))
  assert.deepEqual([...ui.missing],[])
})

test('AI results open as a graphical summary dialog from the top bar', async () => {
  const metrics={dps:{before:5000,after:5500,delta:500,percent:10},ehp:{before:1600,after:1800,delta:200,percent:12.5}}
  const preset={kind:'buy',budgetFit:'within',knownCost:3,craftReserve:0,remaining:7,remainingAfterReserve:7,result:{comparable:true,metrics},actions:[{id:'offer-1',kind:'buy',slot:'Amulet',name:'Stellar',price:{amount:3,currency:'divine'},marketLink:link}]}
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const shared={revision:4,baselineId,pool:[],crafts:[],results:{
    planUpgrades:{status:'ok',data:{budget:{amount:10,currency:'divine'},recommendation:preset,plans:[preset],evaluated:1,elapsedMs:10},warnings:[],provenance:{baselineId,scenario:'map',source:'ai',sharedAt:time}},
    findGear:{status:'ok',data:{offers:[offer],search:link,fetched:1,live:true},warnings:[],provenance:{baselineId,league:'TestLeague',queriedAt:time,realm:'cn'}},
    diagnose:{status:'ok',data:{findings:[{message:'Spirit is short'}],gate:false,notes:['Something']},warnings:[],provenance:{baselineId,gamePatch:'1.0.0'}},
    lookup:{status:'ok',data:{title:'灵体',hits:[{name:'灵体'}]},warnings:[],provenance:{baselineId}},
  }}
  const ui=mount('zh',{snapshot:{...baseline,workspace:shared}})
  await ui.settle()
  await ui.click('共享结果 4')
  const modal=ui.find(n=>n.type==='div'&&String(n.props?.className||'').includes('p2c-ai-modal'))
  assert.ok(modal)
  const text=ui.text()
  assert.match(text,/都会同步到这张共享工作区卡片/)
  assert.match(text,/预设方案/)
  assert.match(text,/Stellar/)
  assert.match(text,/来源：AI/)
  assert.match(text,/角色体检/)
  assert.match(text,/体检发现/)
  assert.match(text,/Spirit is short/)
  assert.match(text,/灵体/)
  assert.ok(ui.find(n=>n.type==='div'&&String(n.props?.className||'').includes('p2c-ai-metric')))
  assert.deepEqual([...ui.missing],[])
  await ui.click('关闭')
  assert.ok(!ui.find(n=>n.type==='div'&&String(n.props?.className||'').includes('p2c-ai-modal')))
})

test('polling reads only the workspace revision and fetches the full workspace when it changes', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const offer2={...offer,id:'2',name:'Second'}
  let server={revision:3,baselineId,pool:[offer],crafts:[],results:{}}
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>p.op==='workspace-revision'?{result:{revision:server.revision,baselineId:server.baselineId}}:p.op==='workspace'?{result:server}:undefined})
  await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='workspace').length,1)
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  await ui.tick()
  assert.equal(ui.calls.filter(c=>c.op==='workspace-revision').length,1)
  assert.equal(ui.calls.filter(c=>c.op==='workspace').length,1)
  server={...server,revision:5,pool:[offer,offer2]}
  await ui.tick()
  assert.equal(ui.calls.filter(c=>c.op==='workspace').length,2)
  assert.match(ui.text(),/Second/)
  assert.equal(ui.calls.filter(c=>c.op==='syncWorkspace').length,0)
  assert.deepEqual([...ui.missing],[])
})

test('local candidate edits sync with the applied revision and hydration does not echo', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const server={revision:3,baselineId,pool:[offer],crafts:[],results:{}}
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>{
    if(p.op==='syncWorkspace') return {result:{baselineId:p.data.baselineId,revision:p.data.revision+1,pool:p.data.pool,crafts:p.data.crafts,merged:false}}
    if(p.op==='workspace-revision') return {result:{revision:server.revision,baselineId}}
    return undefined
  }})
  await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='syncWorkspace').length,0)
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  await ui.click('移出')
  await ui.settle()
  const syncs=ui.calls.filter(c=>c.op==='syncWorkspace')
  assert.equal(syncs.length,1)
  assert.equal(syncs[0].data.revision,3)
  assert.deepEqual(syncs[0].data.pool,[])
  assert.deepEqual(syncs[0].data.crafts,[])
  assert.ok(!JSON.stringify(syncs[0]).includes('expired'))
  assert.ok(!/Stellar/.test(ui.text()))
  assert.deepEqual([...ui.missing],[])
})

test('a revision conflict refetches the workspace and replays the local delta without losing remote additions', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const offer2={...offer,id:'2',name:'Second'}
  let server={revision:3,baselineId,pool:[offer],crafts:[],results:{}}
  let conflictOnce=true
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>{
    if(p.op==='workspace') return {result:server}
    if(p.op==='workspace-revision') return {result:{revision:server.revision,baselineId}}
    if(p.op==='syncWorkspace'){
      if(conflictOnce){conflictOnce=false;server={...server,revision:5,pool:[offer,offer2]}}
      if(p.data.revision<server.revision) return {ok:false,error:'WORKSPACE_REVISION_CONFLICT'}
      if(p.data.revision>server.revision) return {ok:false,error:'WORKSPACE_REVISION_CONFLICT'}
      server={...server,revision:server.revision+1,pool:p.data.pool,crafts:p.data.crafts}
      return {result:{baselineId:server.baselineId,revision:server.revision,pool:p.data.pool,crafts:p.data.crafts,merged:true}}
    }
    return undefined
  }})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  await ui.click('移出')
  for(let i=0;i<12;i++) await ui.settle()
  const syncs=ui.calls.filter(c=>c.op==='syncWorkspace')
  assert.equal(syncs.length,2)
  assert.equal(syncs[0].data.revision,3)
  assert.deepEqual(syncs[0].data.pool,[])
  assert.equal(syncs[1].data.revision,5)
  assert.deepEqual(syncs[1].data.pool.map(x=>x.id),['2'])
  assert.ok(!/Stellar/.test(ui.text()))
  assert.match(ui.text(),/Second/)
  assert.deepEqual([...ui.missing],[])
})

test('a mismatched-baseline acknowledgement is ignored instead of wiping local edits', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const offer2={...offer,id:'2',name:'Second'}
  const other='b'.repeat(64)
  const server={revision:3,baselineId,pool:[offer,offer2],crafts:[],results:{}}
  let flipped=false
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>{
    if(p.op==='syncWorkspace'){flipped=true;return {result:{baselineId:other,revision:9,pool:[],crafts:[],merged:false}}}
    if(flipped&&p.op==='workspace-revision') return {result:{baselineId:other,revision:9}}
    if(flipped&&p.op==='workspace') return {result:{baselineId:other,revision:9,pool:[],crafts:[],results:{}}}
    return undefined
  }})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  assert.match(ui.text(),/Second/)
  await ui.click('移出')
  await ui.settle(); await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='syncWorkspace').length,1)
  assert.match(ui.text(),/Second/)
  assert.ok(!/Stellar/.test(ui.text()))
  assert.equal(ui.readCount(),2)
  assert.deepEqual([...ui.missing],[])
})

test('a transient sync failure is retried on a later tick without losing the local edit', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  let server={revision:3,baselineId,pool:[offer],crafts:[],results:{}}
  let failOnce=true
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>{
    if(p.op==='syncWorkspace'){
      if(failOnce){failOnce=false;return {ok:false,error:'offline'}}
      server={...server,revision:p.data.revision+1,pool:p.data.pool,crafts:p.data.crafts}
      return {result:{baselineId:server.baselineId,revision:server.revision,pool:p.data.pool,crafts:p.data.crafts,merged:false}}
    }
    if(p.op==='workspace-revision') return {result:{baselineId:server.baselineId,revision:server.revision}}
    if(p.op==='workspace') return {result:server}
    return undefined
  }})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  await ui.click('移出')
  await ui.settle(); await ui.settle()
  assert.equal(ui.calls.filter(c=>c.op==='syncWorkspace').length,1)
  assert.deepEqual(server.pool.map(x=>x.id),['1'])
  await ui.tick()
  const syncs=ui.calls.filter(c=>c.op==='syncWorkspace')
  assert.equal(syncs.length,2)
  assert.equal(syncs[1].data.revision,3)
  assert.deepEqual(syncs[1].data.pool,[])
  assert.deepEqual(server.pool,[])
  assert.equal(server.revision,4)
  await ui.tick()
  assert.equal(ui.calls.filter(c=>c.op==='syncWorkspace').length,2)
  assert.ok(!/Stellar/.test(ui.text()))
  assert.deepEqual([...ui.missing],[])
})

test('a workspace revision reset on a restarted Host is accepted from an authoritative poll', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  let server={revision:5,baselineId,pool:[offer],crafts:[],results:{}}
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>{
    if(p.op==='workspace-revision') return {result:{baselineId:server.baselineId,revision:server.revision}}
    if(p.op==='workspace') return {result:server}
    return undefined
  }})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  const before=ui.calls.filter(c=>c.op==='workspace').length
  server={revision:0,baselineId,pool:[],crafts:[],results:{}}
  await ui.tick()
  assert.equal(ui.calls.filter(c=>c.op==='workspace').length,before+1)
  assert.ok(!/Stellar/.test(ui.text()))
  await ui.tick()
  assert.equal(ui.calls.filter(c=>c.op==='workspace').length,before+1)
  assert.deepEqual([...ui.missing],[])
})

test('a baseline change detected by polling resets the local workspace before hydrating the new baseline', async () => {
  const offer={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const fresh={...offer,id:'9',name:'Fresh'}
  const other='b'.repeat(64)
  const server={revision:3,baselineId,pool:[offer],crafts:[],results:{}}
  let switched=false
  const nextSnapshot={...baseline,provenance:{...baseline.provenance,baselineId:other},workspace:{revision:4,baselineId:other,pool:[fresh],crafts:[],results:{}}}
  const ui=mount('zh',{snapshot:{...baseline,workspace:server},hook:p=>{
    if(p.op==='workspace-revision') return {result:switched?{baselineId:other,revision:4}:{baselineId,revision:3}}
    if(p.op==='workspace') return {result:switched?nextSnapshot.workspace:server}
    if(p.op==='status'&&switched) return {result:nextSnapshot}
    return undefined
  }})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/Stellar/)
  switched=true
  await ui.tick()
  assert.equal(ui.readCount(),2)
  assert.ok(!/Stellar/.test(ui.text()))
  assert.match(ui.text(),/Fresh/)
  assert.deepEqual([...ui.missing],[])
})

test('candidate expiry counts down locally and expired entries can be cleared without a workspace refresh', async () => {
  const base={id:'1',name:'Stellar',equipmentSlot:'Amulet',tryable:true,price:{amount:3,currency:'divine'},marketLink:link,mods:['+35 to Life']}
  const stale={...base,queriedAt:Date.now()-21*60*1000}
  const server={revision:3,baselineId,pool:[stale],crafts:[],results:{}}
  const ui=mount('zh',{snapshot:{...baseline,workspace:server}})
  await ui.settle()
  await ui.click('提升'); await ui.click('整套预算方案')
  assert.match(ui.text(),/已过期/)
  await ui.click('清理过期')
  await ui.settle()
  const syncs=ui.calls.filter(c=>c.op==='syncWorkspace')
  assert.equal(syncs.length,1)
  assert.deepEqual(syncs[0].data.pool,[])
  assert.ok(!JSON.stringify(syncs[0]).includes('expired'))
  assert.ok(!/Stellar/.test(ui.text()))
  const fresh={...base,queriedAt:Date.now()}
  const ui2=mount('zh',{snapshot:{...baseline,workspace:{...server,pool:[fresh]}}})
  await ui2.settle()
  await ui2.click('提升'); await ui2.click('整套预算方案')
  assert.match(ui2.text(),/Stellar/)
  assert.ok(!/已过期/.test(ui2.text()))
  assert.deepEqual([...ui2.missing],[])
})


test('AI-verified plan tiers render in the budget view and drive the header gains preview', async () => {
  const metricsA={dps:{before:5000,after:7750,delta:2750,percent:55},ehp:{before:1600,after:5000,delta:3400,percent:212.5}}
  const metricsB={dps:{before:5000,after:8200,delta:3200,percent:64},ehp:{before:1600,after:5100,delta:3500,percent:218.75}}
  const tiers=[
    {id:'tier-1',kind:'buy',budgetFit:'within',label:'首选 · 51 ex',recommended:true,knownCost:51,
      actions:[{id:'tier-1-a1',kind:'buy',slot:'Helmet',name:'劲风 坚额 影蔽之面',replaces:'暴怒 战角',why:'+95 生命，冰抗 36，电抗 25',price:{amount:15,currency:'exalted'}}],
      notes:['洗掉 21 个零收益天赋点，约 45,045 金币。'],
      result:{mode:'gear',comparable:true,metrics:metricsA}},
    {id:'tier-2',kind:'buy',budgetFit:'within',label:'备选 · 60 ex',recommended:false,knownCost:60,
      actions:[{id:'tier-2-a1',kind:'buy',slot:'Gloves',name:'剧痛 健臂 潜行护腕',replaces:'邪风 护手'}],
      notes:[],result:{mode:'gear',comparable:true,metrics:metricsB}},
  ]
  const data={origin:'ai-verified',title:'异界 T15 与升华四升级路线',summary:'先补齐三抗与生命，再补伤害。',method:'pob2 what-if 整套试算（只读）',notes:['价格来自国服挂单（11:40–11:47），仅作参考。'],currency:'exalted',budget:{amount:60,currency:'exalted'},plans:tiers,recommendation:tiers[0],bestSingle:null,bestCombination:null,evaluated:2,bounded:true}
  const shared={revision:5,baselineId,pool:[],crafts:[],results:{planUpgrades:{status:'ok',data,warnings:[],provenance:{baselineId,realm:'cn',scenario:'map',source:'ai',sharedAt:time,queriedAt:time,league:'瓦尔克拉斯征服者'}}}}
  const snapshot={...baseline,data:{...baseline.data,card:{...baseline.data.card,values:{dps:5000,ehp:1600,life:1000,es:100,spirit:70,spiritTotal:130},alerts:[]}},workspace:shared}
  const ui=mount('zh',{snapshot})
  await ui.settle()
  const head=ui.find(n=>n.props?.className==='p2c-hero-gains')
  assert.ok(head,'header gains element missing')
  assert.match(ui.text(),/AI 试算方案 主伤害 \+55% · 有效生命 \+212\.5%/)
  await ui.click('提升');await ui.click('整套预算方案')
  const text=ui.text()
  assert.match(text,/整套预算方案/)
  assert.match(text,/AI 试算方案/)
  assert.match(text,/以下方案由 AI 用完整引擎逐套试算后记录/)
  assert.match(text,/异界 T15 与升华四升级路线/)
  assert.match(text,/先补齐三抗与生命，再补伤害。/)
  assert.match(text,/试算方法: pob2 what-if 整套试算（只读）/)
  assert.match(text,/价格来自国服挂单（11:40–11:47），仅作参考。/)
  assert.ok(ui.find(n=>n.type==='h4'&&stringOfNode(n)==='首选 · 51 ex'),'recommended tier heading missing')
  assert.ok(ui.find(n=>n.type==='h4'&&stringOfNode(n)==='备选 · 60 ex'),'second tier heading missing')
  assert.ok(ui.find(n=>n.props?.className==='p2c-plan-tier is-recommended'),'recommended tier class missing')
  assert.match(text,/首选/)
  assert.match(text,/劲风 坚额 影蔽之面/)
  assert.match(text,/替换: 暴怒 战角/)
  assert.match(text,/\+95 生命，冰抗 36，电抗 25/)
  assert.match(text,/洗掉 21 个零收益天赋点，约 45,045 金币。/)
  assert.match(text,/→ 7,750 \(\+55%\)/)
  assert.match(text,/→ 5,000 \(\+212\.5%\)/)
  assert.match(text,/主伤害 5,000 8,200 64%/);assert.match(text,/有效生命 1,600 5,100 218\.75%/)
  assert.doesNotMatch(text,/预设方案/)
  assert.deepEqual([...ui.missing],[])
  await ui.click('共享结果 1')
  assert.match(ui.text(),/首选 · 51 ex/)
  assert.match(ui.text(),/备选 · 60 ex/)
})

function stringOfNode(n){
  if(typeof n==='string'||typeof n==='number')return String(n)
  if(n&&typeof n==='object'&&n.type!=='style')return (n.children||[]).map(stringOfNode).join(' ')
  return ''
}
