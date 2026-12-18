import test from 'node:test'
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { cliAssetName, createUpdater, createVersionChecker, parseChecksum } from '../updater.js'

const now = 1_700_000_000_000
const asset = 'pob4agents2-0.2.17-windows-x64.zip'
const zipBytes = Buffer.from('zip-bytes')
const zipSha = createHash('sha256').update(zipBytes).digest('hex')
const report = {
  checkedAt: now,
  pobCli: { status: 'update-available', current: '0.2.13', latest: '0.2.17', sourceKey: 'verSourcePobCli' },
  engine: { status: 'update-available', current: '0.26.0+dev.abc', latest: 'poe2-v0.2.17', dataVersion: 'data-30', treeVersion: '1_0', sourceKey: 'verSourceEngine' },
  poeBrain: { status: 'update-available', current: '0.7.1', latest: '0.9.0', sourceKey: 'verSourceBrainPypi' },
}

async function workspace() {
  const root = await mkdtemp(join(tmpdir(), 'dsh-poe2-updater-test-'))
  const app = join(root, 'app'), state = join(root, 'state')
  await mkdir(join(app, 'assets'), { recursive: true })
  await writeFile(join(app, 'pob2.exe'), 'old-pob2')
  await writeFile(join(app, 'assets', 'data.txt'), 'old-data')
  await mkdir(state, { recursive: true })
  return { root, app, state }
}

const releaseFetcher = (requested) => async (url) => {
  requested.push(url)
  if (url.endsWith('/SHA256SUMS.txt')) return { ok: true, arrayBuffer: async () => Buffer.from(`${zipSha}  ${asset}\n`) }
  if (url.endsWith(`/${asset}`)) return { ok: true, arrayBuffer: async () => zipBytes }
  return { ok: false, status: 404 }
}

const releaseExtract = async (archivePath, target) => {
  await mkdir(join(target, 'assets'), { recursive: true })
  await writeFile(join(target, 'pob2.exe'), 'new-pob2')
  await writeFile(join(target, 'cpu_worker.cjs'), 'worker')
  await writeFile(join(target, 'koffi.node'), 'native')
  await writeFile(join(target, 'assets', 'data.txt'), 'new-data')
}

test('release checksums and CLI asset names are validated', () => {
  const sha = 'a'.repeat(64), other = 'b'.repeat(64)
  const sums = `${sha}  ${asset}\n${other} *pob4agents2-0.2.17-linux-x64.tar.gz\n`
  assert.equal(parseChecksum(sums, asset), sha)
  assert.equal(parseChecksum(sums, 'pob4agents2-0.2.17-linux-x64.tar.gz'), other)
  assert.equal(parseChecksum(sums, 'missing.zip'), null)
  assert.equal(parseChecksum('not a checksum', 'x'), null)
  assert.equal(cliAssetName('0.2.17', 'win32', 'x64'), asset)
  assert.equal(cliAssetName('0.2.17', 'linux', 'arm64'), 'pob4agents2-0.2.17-linux-arm64.tar.gz')
  assert.equal(cliAssetName('0.2.17', 'darwin', 'x64'), 'pob4agents2-0.2.17-macos-x64.tar.gz')
  assert.equal(cliAssetName('0.2.17', 'win32', 'ia32'), null)
  assert.equal(cliAssetName('latest', 'win32', 'x64'), null)
})

test('version checker trusts updateAvailable for the engine and exposes rule data', async () => {
  const pobRun = async (args) => {
    if (args.includes('--cli')) return { cli: { current: '0.2.13', latest: '0.2.17', upToDate: false } }
    return { localPobVersion: '0.26.0+dev.abc', remotePobVersion: 'poe2-v0.2.17', remoteReleaseTag: 'poe2-v0.2.17', checkedAt: now / 1000, state: 'up_to_date', updateAvailable: true, dataVersion: 'data-30', latestTreeVersion: '1_0' }
  }
  const fetcher = async (url) => url.includes('pypi.org') ? { ok: true, json: async () => ({ info: { version: '0.9.0' } }) } : { ok: true, text: async () => 'version = "0.9.0"\n' }
  const check = createVersionChecker({ clock: () => now, pob: { run: pobRun }, brain: async () => ({ version: '0.7.1' }), fetcher })
  const out = await check()
  assert.equal(out.pobCli.status, 'update-available')
  assert.equal(out.pobCli.sourceKey, 'verSourcePobCli')
  assert.equal(out.engine.status, 'update-available')
  assert.equal(out.engine.latest, 'poe2-v0.2.17')
  assert.equal(out.engine.dataVersion, 'data-30')
  assert.equal(out.engine.treeVersion, '1_0')
  assert.equal(out.engine.sourceKey, 'verSourceEngine')
  assert.equal(out.poeBrain.status, 'update-available')
  assert.equal(out.poeBrain.sourceKey, 'verSourceBrainPypi')
  assert.equal(out.rules.current, 'data-30')
  assert.equal(out.rules.latestTree, '1_0')
  assert.equal(out.rules.status, 'info')
  assert.equal(out.rules.sourceKey, 'verSourceRules')
  assert.equal(out.brainMain.status, 'info')
  assert.equal(out.brainMain.current, '0.7.1')
  assert.equal(out.companion.status, 'info')
  assert.equal(out.ninja.status, 'info')

  const engineBase = { localPobVersion: '0.26.0+dev.abc', remotePobVersion: 'poe2-v0.2.17', checkedAt: now / 1000, state: 'up_to_date' }
  const make = (payload) => createVersionChecker({ clock: () => now, fetcher: async () => ({ ok: false }), brain: async () => { throw new Error('offline') }, pob: { run: async (args) => args.includes('--cli') ? { cli: { current: '0.2.13', latest: '0.2.13', upToDate: true } } : payload } })
  const current = (await make({ ...engineBase, updateAvailable: false })()).engine
  assert.equal(current.status, 'current')
  assert.equal(current.latest, '0.26.0+dev.abc')
  const stale = (await make({ ...engineBase, updateAvailable: true, checkedAt: now / 1000 - 90 })()).engine
  assert.equal(stale.status, 'unknown')
  assert.equal(stale.sourceKey, 'verSourceEngineStale')
  const offline = (await make({ ...engineBase, updateAvailable: true, networkError: 'ECONNRESET' })()).engine
  assert.equal(offline.status, 'unknown')
  assert.equal(offline.sourceKey, 'verSourceEngineNetwork')
  const tagless = (await make({ ...engineBase, updateAvailable: true, remotePobVersion: 'nightly' })()).engine
  assert.equal(tagless.status, 'unknown')
  assert.equal(tagless.sourceKey, 'verSourceEngineUnverified')
})

test('update all updates CLI with backup, engine and poe2brain, then re-checks', async () => {
  const { root, app, state } = await workspace()
  const requested = [], pobCalls = []
  const updated = {
    ...report,
    pobCli: { status: 'current', current: '0.2.17', latest: '0.2.17' },
    engine: { status: 'current', current: '0.26.0+dev.def', latest: '0.26.0+dev.def' },
    poeBrain: { status: 'current', current: '0.9.0', latest: '0.9.0' },
  }
  let checks = 0
  const updater = createUpdater({
    pob: { run: async (args) => { pobCalls.push(args); return args[0] === 'stop' ? { ok: true } : { ok: true, state: 'updated', localPobVersion: '0.26.0+dev.def', dataVersion: 'data-31', latestTreeVersion: '1_0' } } },
    brainUpdate: async () => ({ response: { ok: true, exitCode: 0 }, data: { ok: true, version: '0.9.0', steps: [{ name: 'git_pull' }] } }),
    checkVersions: async () => (++checks === 1 ? report : updated),
    appDir: app, stateDir: state, fetcher: releaseFetcher(requested), clock: () => now, platform: 'win32', arch: 'x64',
    run: async (binary, args) => binary.endsWith('pob2.exe') && args[0] === '--version' ? { ok: true, stdout: 'pob2 0.2.17 (poe2)\n', stderr: '' } : { ok: true, stdout: '', stderr: '' },
    extract: releaseExtract, tempRoot: root,
  })
  const out = await updater.applyUpdates()
  assert.deepEqual(out.items.map(item => [item.key, item.status]), [['pobCli', 'updated'], ['engine', 'updated'], ['poeBrain', 'updated']])
  assert.equal(out.items[0].to, '0.2.17')
  assert.equal(out.items[1].to, '0.26.0+dev.def')
  assert.equal(out.items[1].dataVersion, 'data-31')
  assert.equal(out.items[2].to, '0.9.0')
  assert.equal(await readFile(join(app, 'pob2.exe'), 'utf8'), 'new-pob2')
  assert.equal(await readFile(join(app, 'assets', 'data.txt'), 'utf8'), 'new-data')
  assert.ok(requested.some(url => url.endsWith(`/poe2-v0.2.17/${asset}`)))
  assert.ok(requested.some(url => url.endsWith('/poe2-v0.2.17/SHA256SUMS.txt')))
  assert.equal(pobCalls[0][0], 'stop')
  const backups = await readdir(join(state, 'update-backup'))
  assert.equal(backups.length, 1)
  assert.equal(await readFile(join(state, 'update-backup', backups[0], 'pob2.exe'), 'utf8'), 'old-pob2')
  assert.equal(out.check.pobCli.status, 'current')
  assert.equal(checks, 2)
  await rm(root, { recursive: true, force: true })
})

test('CLI checksum mismatch skips the copy and continues with other sources', async () => {
  const { root, app, state } = await workspace()
  let checks = 0
  const updater = createUpdater({
    pob: { run: async (args) => args[0] === 'stop' ? { ok: true } : { ok: true, state: 'updated', localPobVersion: '0.26.0+dev.def' } },
    brainUpdate: async () => ({ response: { ok: true, exitCode: 0 }, data: { ok: true, version: '0.9.0' } }),
    checkVersions: async () => (++checks === 1 ? { ...report, poeBrain: { status: 'current', current: '0.7.1', latest: '0.7.1' } } : report),
    appDir: app, stateDir: state, platform: 'win32', arch: 'x64', clock: () => now, tempRoot: root,
    fetcher: async (url) => {
      if (url.endsWith('/SHA256SUMS.txt')) return { ok: true, arrayBuffer: async () => Buffer.from(`${'c'.repeat(64)}  ${asset}\n`) }
      return { ok: true, arrayBuffer: async () => zipBytes }
    },
    run: async () => ({ ok: true, stdout: '', stderr: '' }), extract: releaseExtract,
  })
  const out = await updater.applyUpdates()
  assert.deepEqual(out.items.map(item => [item.key, item.status]), [['pobCli', 'failed'], ['engine', 'updated'], ['poeBrain', 'current']])
  assert.equal(out.items[0].code, 'UPDATE_CHECKSUM_MISMATCH')
  assert.equal(out.items[0].rolledBack, false)
  assert.equal(await readFile(join(app, 'pob2.exe'), 'utf8'), 'old-pob2')
  await rm(root, { recursive: true, force: true })
})

test('a failed CLI verification rolls the app directory back to the backup', async () => {
  const { root, app, state } = await workspace()
  const updater = createUpdater({
    pob: { run: async () => ({ ok: true, state: 'updated', localPobVersion: '0.26.0+dev.def' }) },
    checkVersions: async () => ({ ...report, engine: { status: 'current', current: '0.26.0+dev.abc', latest: '0.26.0+dev.abc' }, poeBrain: { status: 'current', current: '0.7.1', latest: '0.7.1' } }),
    appDir: app, stateDir: state, platform: 'win32', arch: 'x64', clock: () => now, tempRoot: root,
    fetcher: releaseFetcher([]), extract: releaseExtract,
    run: async () => ({ ok: true, stdout: 'pob2 0.2.16 (poe2)\n', stderr: '' }),
  })
  const out = await updater.applyUpdates()
  assert.equal(out.items[0].status, 'failed')
  assert.equal(out.items[0].code, 'UPDATE_VERIFY_FAILED')
  assert.equal(out.items[0].rolledBack, true)
  assert.equal(await readFile(join(app, 'pob2.exe'), 'utf8'), 'old-pob2')
  assert.equal(await readFile(join(app, 'assets', 'data.txt'), 'utf8'), 'old-data')
  await rm(root, { recursive: true, force: true })
})

test('unverified sources are skipped and failed poe2brain updates are localized codes', async () => {
  const { root, app, state } = await workspace()
  const brainCalls = []
  const updater = createUpdater({
    pob: { run: async () => ({ ok: true, state: 'updated', localPobVersion: '0.26.0+dev.def' }) },
    brainUpdate: async (opts) => { brainCalls.push(opts); return { response: { ok: false, exitCode: 1, stderr: 'uv sync failed' }, data: null } },
    checkVersions: async () => ({ ...report, pobCli: { status: 'unknown' } }),
    appDir: app, stateDir: state, platform: 'win32', arch: 'x64', clock: () => now, tempRoot: root,
    fetcher: releaseFetcher([]), extract: releaseExtract, run: async () => ({ ok: true, stdout: '', stderr: '' }),
  })
  const out = await updater.applyUpdates()
  assert.deepEqual(out.items.map(item => [item.key, item.status, item.code]), [['pobCli', 'skipped', 'UPDATE_SOURCE_UNVERIFIED'], ['engine', 'updated', undefined], ['poeBrain', 'failed', 'UPDATE_BRAIN_FAILED']])
  assert.match(out.items[2].message, /uv sync failed/)
  assert.equal(brainCalls.length, 2)
  assert.notEqual(brainCalls[0].cn, true)
  assert.equal(brainCalls[1].cn, true)
  await rm(root, { recursive: true, force: true })
})

test('poe2brain update retries once with --cn mirrors and reports the successful retry', async () => {
  const { root, app, state } = await workspace()
  const brainCalls = []
  let checks = 0
  const updater = createUpdater({
    pob: { run: async () => ({ ok: true, state: 'updated', localPobVersion: '0.26.0+dev.def' }) },
    brainUpdate: async (opts) => {
      brainCalls.push(opts)
      if (opts.cn === true) return { response: { ok: true, exitCode: 0 }, data: { ok: true, version: '0.9.0', steps: [{ name: 'git_pull' }, { name: 'uv_sync' }, { name: 'bootstrap_pob2' }] } }
      return { response: { ok: true, exitCode: 1 }, data: { ok: false, error: 'uv sync failed; retry with --cn for Aliyun/Tsinghua/NJU mirrors.' } }
    },
    checkVersions: async () => (++checks === 1 ? { ...report, pobCli: { status: 'current', current: '0.2.17', latest: '0.2.17' }, engine: { status: 'current', current: '0.26.0+dev.def', latest: '0.26.0+dev.def' } } : { ...report, pobCli: { status: 'current', current: '0.2.17', latest: '0.2.17' }, engine: { status: 'current', current: '0.26.0+dev.def', latest: '0.26.0+dev.def' }, poeBrain: { status: 'current', current: '0.9.0', latest: '0.9.0' } }),
    appDir: app, stateDir: state, platform: 'win32', arch: 'x64', clock: () => now, tempRoot: root,
    fetcher: releaseFetcher([]), extract: releaseExtract, run: async () => ({ ok: true, stdout: '', stderr: '' }),
  })
  const out = await updater.applyUpdates()
  assert.equal(out.items[2].status, 'updated')
  assert.equal(out.items[2].to, '0.9.0')
  assert.deepEqual(brainCalls.map(call => call.cn === true), [false, true])
  assert.equal(out.check.poeBrain.status, 'current')
  await rm(root, { recursive: true, force: true })
})

test('poe2brain failure diagnostics include the failing step stderr', async () => {
  const { root, app, state } = await workspace()
  const updater = createUpdater({
    pob: { run: async () => ({ ok: true, state: 'updated', localPobVersion: '0.26.0+dev.def' }) },
    brainUpdate: async () => ({
      response: { ok: true, exitCode: 1 },
      data: {
        ok: false,
        error: 'uv sync failed; retry with --cn for Aliyun/Tsinghua/NJU mirrors.',
        steps: [
          { step: 'git_pull', ok: true },
          { step: 'uv_sync', ok: false, stderr: 'error: Failed to initialize cache: 拒绝访问。 (os error 5)' },
        ],
      },
    }),
    checkVersions: async () => ({ ...report, pobCli: { status: 'current', current: '0.2.17', latest: '0.2.17' }, engine: { status: 'current', current: '0.26.0+dev.def', latest: '0.26.0+dev.def' } }),
    appDir: app, stateDir: state, platform: 'win32', arch: 'x64', clock: () => now, tempRoot: root,
    fetcher: releaseFetcher([]), extract: releaseExtract, run: async () => ({ ok: true, stdout: '', stderr: '' }),
  })
  const out = await updater.applyUpdates()
  assert.equal(out.items[2].status, 'failed')
  assert.match(out.items[2].message, /uv sync failed/)
  assert.match(out.items[2].message, /拒绝访问/)
  await rm(root, { recursive: true, force: true })
})

test('an aborted update stops before touching any source', async () => {
  const { root, app, state } = await workspace()
  const ctrl = new AbortController()
  const updater = createUpdater({ checkVersions: async () => report, appDir: app, stateDir: state, tempRoot: root })
  ctrl.abort()
  await assert.rejects(updater.applyUpdates({ signal: ctrl.signal }))
  assert.equal(await readFile(join(app, 'pob2.exe'), 'utf8'), 'old-pob2')
  await rm(root, { recursive: true, force: true })
})
