import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createOperations } from '../operations.js'
import { characterRunner, createPobRunner, legacyCharacterSource } from '../runtime.js'

const file = resolve('dsh-poe2brain-panel/character.json')
const fingerprint = async () => createHash('sha256').update(await readFile(file)).digest('hex')
const before = await fingerprint()
const source = legacyCharacterSource(file)
await source()
console.log('PASS: the configured old-panel file holds a supported WeGame source; source not printed')
if (process.argv.includes('--import')) {
  const listener = createServer()
  await new Promise((ok, bad) => { listener.once('error', bad); listener.listen(0, '127.0.0.1', ok) })
  const port = listener.address().port
  await new Promise((ok, bad) => listener.close(err => err ? bad(err) : ok()))
  const dir = await mkdtemp(join(tmpdir(), 'poe2-legacy-probe-'))
  const shared = resolve(process.env.LOCALAPPDATA, 'pob4agents2')
  const pob = createPobRunner({ binary: resolve('pob4agents/app/pob2.exe'), runtimeDir:dir, engineDir:join(shared,'engine'), port })
  try {
    const operations = createOperations({ runners: { legacySource: source, refresh: characterRunner(pob, { verifyRuntime: () => pob.validateIsolation(shared) }) } })
    const started = operations.start('refreshLegacyCharacter', { onlyIfEmpty: true })
    const ended = await operations.wait(started.id)
    assert.equal(ended.status, 'completed', ended.error || 'Unable to verify the legacy import')
    assert.equal(ended.result.provenance.characterSource, 'legacy')
    assert.equal(ended.result.provenance.scenario, 'as-imported')
    assert.ok(ended.result.warnings.includes('QUEST_CORRECTIONS_NOT_APPLIED'))
    assert.ok(ended.result.data?.card?.build)
    assert.ok(Number.isFinite(ended.result.provenance.importedAt))
    assert.ok(!JSON.stringify(ended).includes(await source()),'The source must never be returned in a job')
    console.log('PASS: isolated PoB2 imported and computed the saved character without legacy corrections; no profile write')
  } finally {
    const stopped = await pob.run(['stop'], { timeoutMs: 5000 }).then(() => true, () => false)
    if (stopped) await rm(dir, { recursive: true, force: true })
    else console.warn('Scratch daemon did not confirm stop; scratch state retained')
  }
}
assert.ok(await fingerprint() === before, 'The original character config must remain byte-identical')
console.log('PASS: old character configuration is byte-identical')
