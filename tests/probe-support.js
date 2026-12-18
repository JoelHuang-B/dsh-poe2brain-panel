import assert from 'node:assert/strict'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { createPobRunner, createBrainSupportEditor } from '../runtime.js'
import { createOperations, memoryState } from '../operations.js'
import { createActions } from '../actions.js'

const socket = createServer()
await new Promise((done,fail)=>{socket.once('error',fail);socket.listen(0,'127.0.0.1',done)})
const port = socket.address().port
await new Promise(done=>socket.close(done))
const root = await mkdtemp(join(tmpdir(),'poe2-support-probe-'))
const live = resolve(process.env.LOCALAPPDATA,'pob4agents2')
const pob = createPobRunner({binary:resolve('pob4agents/app/pob2.exe'),runtimeDir:root,engineDir:join(live,'engine'),port})
await pob.validateIsolation(live)
const supportEditor = createBrainSupportEditor({binary:resolve('poe2brain/.venv/Scripts/poe2.exe'),engineSeed:join(process.env.USERPROFILE,'.cache','poe2brain','pob2'),runtimeDir:root})
assert.ok(supportEditor)
const state = memoryState()
const operations = createOperations({state,actions:createActions({pob,supportEditor}),runners:{refresh:async ({source})=>({code:source,summary:{build:{level:1}},provenance:{realm:'cn'}})}})
const invoke=async (action,data)=>{const job=await operations.wait(operations.start(action,data).id);assert.equal(job.status,'completed',job.error);return job.result.data}
const slot = 'compare'
const read=async ()=>(await pob.run(['skills','--full','--target',slot,'--offline','--fields','groups'])).groups
const beforeGem='Metadata/Items/Gems/SkillGemRapidAttacksSupportTwo'
const afterGem='Metadata/Items/Gems/SkillGemRapidAttacksSupport'
try {
  const original = (await readFile('poe2brain/tests/fixtures/iceshot_code.txt','utf8')).trim()
  console.log('20% Loading public Ice Shot fixture in the scratch runtime')
  await pob.load(original,slot)
  const groups = await read()
  const gem = groups.find(group=>group.index===8&&group.isMain)?.gems?.find(gem=>gem.gemId===beforeGem&&gem.support)
  assert.ok(gem)
  const {provenance:{baselineId}}=await operations.refreshCharacter({source:original})
  const {id:draftId}=await invoke('createDraft',{baselineId,name:'Public support probe'})
  console.log('50% Running the exact draft edit operation with a copied poe2brain engine')
  const edited=await invoke('editDraft',{draftId,revision:1,change:{kind:'support',group:8,gem:gem.index,support:'Rapid Attacks I'}})
  assert.equal(edited.revision,2)
  const changed = await read()
  const replacement=changed.find(group=>group.index===8)?.gems?.find(candidate=>candidate.index===gem.index)
  assert.equal(replacement?.gemId,afterGem)
  for(const key of ['level','quality','enabled','enableGlobal1','enableGlobal2']) assert.equal(replacement[key],gem[key],key)
  assert.deepEqual(changed.map(group=>({...group,gems:group.gems.filter(candidate=>group.index!==8||candidate.index!==gem.index)})),groups.map(group=>({...group,gems:group.gems.filter(candidate=>group.index!==8||candidate.index!==gem.index)})))
  console.log('75% Reading back a newly imported draft and undoing the original draft')
  const exported=await invoke('exportDraft',{draftId,revision:2})
  const imported=await invoke('createDraft',{baselineId,name:'Roundtrip support probe',source:exported.code})
  assert.notEqual(imported.id,draftId)
  assert.deepEqual(await read(),changed)
  const originalRestored=await invoke('undoDraft',{draftId,revision:2})
  const originalExport=await invoke('exportDraft',{draftId,revision:originalRestored.revision})
  assert.equal(originalExport.code,original)
  await pob.load(originalExport.code,slot)
  assert.deepEqual(await read(),groups)
  assert.equal((await state.read()).baseline.code,original)
  console.log('95% Verified support edit, export/reimport, undo and unchanged baseline')
} finally {
  await operations.close()
  await pob.run(['stop'],{timeoutMs:5000})
  await rm(root,{recursive:true,force:true})
}
