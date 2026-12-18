import assert from 'node:assert/strict'
import { mkdtemp, rm } from 'node:fs/promises'
import { createServer } from 'node:net'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createPobRunner } from '../runtime.js'

// Explicit anonymous probe: no registry/browser/host credential reader and no user role.
const args = ['craft', 'buy-vs-craft', '--base', 'Stellar Amulet', '--ilvl', '82', '--want', 'increased maximum Life', '--realm', 'cn']
const server = createServer()
await new Promise((done, fail) => { server.once('error', fail); server.listen(0, '127.0.0.1', done) })
const port = server.address().port
await new Promise((done, fail) => server.close(error => error ? fail(error) : done()))
const runtimeDir = await mkdtemp(join(tmpdir(), 'poe2-craft-quotes-'))
const live = resolve(process.env.LOCALAPPDATA, 'pob4agents2')
const pob = createPobRunner({ binary: resolve('pob4agents/app/pob2.exe'), runtimeDir, engineDir: resolve(live, 'engine'), port })
const shape = (v, depth = 0) => v == null ? null : Array.isArray(v) ? { count: v.length, entry: depth < 3 ? shape(v[0], depth + 1) : undefined } : typeof v === 'object' && depth < 3 ? Object.fromEntries(Object.entries(v).map(([k, vv]) => [k, shape(vv, depth + 1)])) : typeof v
try {
  await pob.validateIsolation(live)
  for (const [tag, flags] of [['offline', ['--offline']], ['anonymous', []]]) {
    try {
      const result = await pob.run([...args, ...flags], { timeoutMs: 25000 })
      assert.notEqual(result.ok, false)
      console.log(JSON.stringify({ tag, fields: shape(result) }))
      for (const [key, value] of Object.entries(result)) {
        if (/realm|source|warning|confidence|verdict|status|reason|currency|tier/i.test(key) && typeof value === 'string' && /^[\w -]{1,150}$/.test(value)) console.log(JSON.stringify({ tag, key, value }))
      }
    } catch (error) {
      if (!/^POE2-[A-Z0-9-]+$/.test(error.code || '')) throw error
      console.log(JSON.stringify({ tag, code: error.code }))
    }
  }
} finally {
  await pob.run(['stop'], { timeoutMs: 5000 }).catch(() => {})
  await rm(runtimeDir, { recursive: true, force: true })
}
