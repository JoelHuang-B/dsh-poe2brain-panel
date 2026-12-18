import { mkdtemp, readdir, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { resolve, join } from 'node:path'
import { createServer } from 'node:net'
import { createPobRunner, execute, readCliJson } from '../runtime.js'
import { createVersionChecker } from '../updater.js'

const runtime = await mkdtemp(join(tmpdir(), 'poe2-companion-versions-'))
try {
  const live = join(process.env.LOCALAPPDATA, 'pob4agents2')
  const socket=createServer()
  await new Promise((done,reject)=>{socket.once('error',reject);socket.listen(0,'127.0.0.1',done)})
  const port=socket.address().port
  await new Promise(done=>socket.close(done))
  const pob = createPobRunner({ binary:resolve('pob4agents/app/pob2.exe'),runtimeDir:runtime,engineDir:join(live,'engine'),port })
  await pob.validateIsolation(live)
  const binary = resolve('poe2brain/.venv/Scripts/poe2.exe')
  const brain = async (args, {timeoutMs} = {}) => {
    const env=Object.fromEntries(Object.entries(process.env).filter(([key])=>!(/^(POE2BRAIN_|POB2_|POE2_.*(?:SESSID|COOKIE)|POESESSID$)/i.test(key))))
    const result=await execute(binary,[...args,'--json'],{timeoutMs,env:{...env,POE2BRAIN_NO_UPDATE_CHECK:'1',POE2BRAIN_NO_AUTO_UPDATE:'1',POE2BRAIN_LOG:'0',POE2BRAIN_CACHE_DIR:join(runtime,'brain')}})
    if (!result.ok) throw new Error('Local poe2brain version command failed')
    return readCliJson(result.stdout)
  }
  const result=await createVersionChecker({pob,brain})()
  console.log(JSON.stringify({ result, scratchFiles:await readdir(runtime) },null,2))
} finally { await rm(runtime,{recursive:true,force:true}) }
