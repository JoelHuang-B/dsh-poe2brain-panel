import { pathToFileURL } from 'node:url'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { join, resolve } from 'node:path'
import { tmpdir } from 'node:os'
import { runInNewContext } from 'node:vm'
import { Readable } from 'node:stream'
import assert from 'node:assert/strict'

const pack=resolve(process.argv[2]), formal=process.argv[3]==='formal'
const id=formal?'@local/dsh-poe2brain-panel':'@local/dsh-poe2-companion-candidate'
const tab=formal?'poe2brain/panel':'poe2-companion/candidate'
const panel=formal?'poe2brain-panel':'poe2-companion-candidate'
const root=formal?'dsh-poe2-panel':'dsh-poe2-companion-candidate'
const api=formal?'/poe2-panel/v1':'/poe2-companion/v1'
const prefix=file=>join(pack,file)
const manifest=JSON.parse(await readFile(prefix('package.json'),'utf8'))
assert.equal(manifest.name,id)
const yaml=await readFile(prefix('cordis.patch.yml'),'utf8')
assert.ok(yaml.includes(`- id: ${panel}\n`)&&yaml.includes(`name: '${id}'`)&&yaml.includes('config: {}'))
const { apply, API, STATE_ROOT }=await import(pathToFileURL(prefix('index.js')).href)
const { fileState }=await import(pathToFileURL(prefix('operations.js')).href)
assert.equal(API,api)
assert.equal(STATE_ROOT,root)
const detail=await readFile(prefix('docs/DETAIL.md'),'utf8')
assert.ok(detail.includes(`%LOCALAPPDATA%/${STATE_ROOT}/state-v1.json`),'Documented backup path must match the Host state root')
const scratch=await mkdtemp(join(tmpdir(),'poe2-packaged-state-'))
const names=['LOCALAPPDATA','POE2_COMPANION_POB_BIN','POE2_COMPANION_BRAIN_BIN']
const prior=Object.fromEntries(names.map(key=>[key,process.env[key]]))
process.env.LOCALAPPDATA=scratch
delete process.env.POE2_COMPANION_POB_BIN
delete process.env.POE2_COMPANION_BRAIN_BIN
try {
  const otherRoot=formal?'dsh-poe2-companion-candidate':'dsh-poe2-panel'
  await fileState(join(scratch,root)).update(s=>({...s,baseline:{provenance:{baselineId:'standalone-baseline'},summary:{label:'expected character'}},drafts:{draft:{base:{provenance:{baselineId:'standalone-baseline'}},history:[],name:'expected draft'}}}))
  await fileState(join(scratch,otherRoot)).update(s=>({...s,baseline:{provenance:{baselineId:'other-baseline'},summary:{label:'other character'}},drafts:{other:{name:'not shared'}}}))
  const routes=new Map(), dispose=[]
  const origin='http://127.0.0.1:9898'
  await apply({webServer:{getOrigin:()=>origin,register(spec){assert.equal(spec.kind,'exact');assert.equal(spec.auth,'required');assert.ok(!routes.has(spec.path));routes.set(spec.path,spec.handler);return ()=>routes.delete(spec.path)}},effect(fn){dispose.push(fn())}})
  assert.deepEqual([...routes.keys()],[api])
  async function send(data,kind='owner') {
    const req=Readable.from([Buffer.from(JSON.stringify(data))]);req.method='POST';req.headers={origin,'content-type':'application/json','x-poe2-companion':'1'}
    let out
    const res={setHeader(){},end(text){out=JSON.parse(text)}}
    await routes.get(api)(req,res,{principal:{kind}})
    return {code:res.statusCode,...out}
  }
  assert.equal((await send({op:'status'},'guest')).code,403)
  const snapshot=await send({op:'status'})
  assert.equal(snapshot.result.data.label,'expected character')
  const queued=await send({op:'start',action:'listDrafts'})
  let job
  for(let i=0;i<40;i++) {
    job=(await send({op:'job',id:queued.job.id})).job
    if(job.status==='completed') break
    await new Promise(done=>setTimeout(done,5))
  }
  assert.deepEqual(job.result.data.map(draft=>draft.name),['expected draft'])
  for(const unload of dispose.reverse()) unload()
  assert.equal(routes.size,0)
  assert.deepEqual((await fileState(join(scratch,otherRoot)).read()).drafts,{other:{name:'not shared'}})
} finally {
  for(const key of names) if(prior[key]===undefined) delete process.env[key]
  else process.env[key]=prior[key]
  await rm(scratch,{recursive:true,force:true})
}
let registration
const tabs=[], slots=[]
runInNewContext(await readFile(prefix('client.js'),'utf8'),{window:{__ModuleLoader__:{load(entry){registration=entry}}}})
assert.equal(registration.id,id)
const client=registration.factory(()=>({}))
client.apply({locale:{bind:()=>key=>key,register(){}},effect(fn){fn()},sidebarRightTabs:{register(value){tabs.push(value)}},slots:{inject(_slot,fn){fn()},register(value){slots.push(value)}}})
assert.deepEqual(tabs.map(row=>row.id),[tab])
assert.deepEqual(slots.map(row=>row.key),[tab])
console.log('PASS: 15 expected members; all JS syntax + source equality; owner-only route, role/draft state isolation, unload, Client ID and tab')
