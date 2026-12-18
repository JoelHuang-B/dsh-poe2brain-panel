import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { cp, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { execute } from './runtime.js'

const BRAIN_PYPI = 'https://pypi.org/pypi/poe2brain/json'
const BRAIN_MAIN = 'https://raw.githubusercontent.com/lifan-builds/poe2brain/main/pyproject.toml'
const RELEASES_DOWNLOAD = 'https://github.com/Path-of-Agents/pob4agents/releases/download'
const CLI_PACKAGE = 'pob4agents2'
// Errors the panel can explain by itself. Anything else is reported with its raw message.
export const UPDATE_CODES = [
  'UPDATE_SOURCE_UNVERIFIED', 'UPDATE_PLATFORM_UNSUPPORTED', 'UPDATE_CLI_NOT_CONFIGURED',
  'UPDATE_VERSION_INVALID', 'UPDATE_DOWNLOAD_FAILED', 'UPDATE_CHECKSUM_MISSING',
  'UPDATE_CHECKSUM_MISMATCH', 'UPDATE_ARCHIVE_INVALID', 'UPDATE_EXTRACT_FAILED',
  'UPDATE_VERIFY_FAILED', 'UPDATE_ROLLBACK_FAILED', 'UPDATE_ENGINE_FAILED',
  'UPDATE_ENGINE_UNCHANGED', 'UPDATE_BRAIN_FAILED', 'UPDATE_BRAIN_NOT_CONFIGURED', 'UPDATE_FAILED',
]
const KNOWN_CODES = new Set(UPDATE_CODES)
const versions = (v) => typeof v === 'string' && /^\d+\.\d+\.\d+$/.test(v) ? v.split('.').map(Number) : null
const engineVersion = (v) => typeof v === 'string' && /^v?\d+\.\d+\.\d+(?:[-+][a-z\d._-]+)*$/i.test(v)
const releaseTag = (v) => typeof v === 'string' && /^poe2-v\d+\.\d+\.\d+(?:[-+][a-z\d._-]+)*$/i.test(v) ? v : undefined

function compare(current, latest) {
  const a = versions(current), b = versions(latest)
  if (!a || !b) return 'unknown'
  for (let i = 0; i < 3; i++) {
    if (a[i] < b[i]) return 'update-available'
    if (a[i] > b[i]) return 'ahead-of-release'
  }
  return 'current'
}

export function createVersionChecker({ pob, brain, installed = '0.2.1', fetcher = fetch, clock = Date.now }) {
  return async ({ signal } = {}) => {
    const checkedAt = clock()
    const opts = { signal, timeoutMs: 16000 }
    async function get(url, type) {
      const timeout = AbortSignal.timeout(10000)
      const response = await fetcher(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout, redirect: 'error' })
      if (!response.ok) throw new Error('UPSTREAM_HTTP_FAILURE')
      return response[type]()
    }
    async function report(task) {
      try { return { checkedAt, ...await task() } }
      catch { return { checkedAt, status: 'failed' } }
    }
    const [pobCli, engine, poeBrain, brainMain] = await Promise.all([
      report(async () => {
        const x = (await pob.run(['update', '--check', '--cli'], opts)).cli || {}
        return { status: x.upToDate === true && x.current && x.current === x.latest ? 'current' : x.upToDate === false && compare(x.current, x.latest) === 'update-available' ? 'update-available' : 'unknown', current: x.current, latest: x.latest, source: 'pob2 update --check --cli', sourceKey: 'verSourcePobCli' }
      }),
      report(async () => {
        const x = await pob.run(['update', '--check'], opts)
        const current = x.localPobVersion, remote = x.remotePobVersion
        // The engine's check-only path reports state "up_to_date" once the check finished.
        // updateAvailable is the real verdict; remotePobVersion/remoteReleaseTag then carry a release tag.
        const tag = releaseTag(x.remoteReleaseTag) || releaseTag(remote)
        const reportedAt = typeof x.checkedAt === 'number' ? (x.checkedAt < 1e12 ? x.checkedAt * 1000 : x.checkedAt) : null
        // The engine owns its check timestamp. A stale check is not a new verification.
        const fresh = reportedAt !== null && reportedAt >= checkedAt - 3000 && reportedAt <= clock() + 5000
        let status = 'unknown', latest, sourceKey = 'verSourceEngine'
        if (!fresh) sourceKey = 'verSourceEngineStale'
        else if (x.networkError) sourceKey = 'verSourceEngineNetwork'
        else if (!engineVersion(current)) sourceKey = 'verSourceEngineUnverified'
        else if (x.updateAvailable === true) {
          if (engineVersion(remote)) { latest = remote; status = remote === current ? 'current' : 'update-available' }
          else if (tag) { latest = tag; status = 'update-available' }
          else sourceKey = 'verSourceEngineUnverified'
        } else if (x.updateAvailable === false) {
          latest = engineVersion(remote) ? remote : current
          status = 'current'
        } else if (engineVersion(remote) && remote === current) {
          latest = remote; status = 'current'
        } else sourceKey = 'verSourceEngineUnverified'
        return { status, current, latest, reportedAt, source: `pob2 update --check: ${x.state || 'no state'}`, sourceKey, dataVersion: x.dataVersion, treeVersion: x.latestTreeVersion }
      }),
      report(async () => {
        const remote = await get(BRAIN_PYPI, 'json')
        const latest = remote.info?.version
        const local = brain ? await brain(['version'], opts) : null
        const current = local?.cli_version || local?.cliVersion || local?.version || local?.versions?.cli
        return { status: compare(current, latest), current, latest, source: 'PyPI (live)', sourceKey: 'verSourceBrainPypi' }
      }),
      report(async () => {
        const manifest = await get(BRAIN_MAIN, 'text')
        const latest = /^version\s*=\s*"(\d+\.\d+\.\d+)"\s*$/m.exec(manifest)?.[1]
        return { status: 'info', latest, source: 'GitHub main manifest; version is not a commit comparison', sourceKey: 'verSourceBrainMain' }
      }),
    ])
    signal?.throwIfAborted()
    const brainMainRow = brainMain.status === 'failed' ? brainMain : { ...brainMain, status: 'info', current: brainMain.current ?? poeBrain?.current }
    return { pobCli, engine, poeBrain, brainMain: brainMainRow, rules: { status: 'info', current: engine.dataVersion, latestTree: engine.treeVersion, checkedAt, source: 'Engine metadata alone does not verify the current CN game patch', sourceKey: 'verSourceRules' }, companion: { status: 'info', current: installed, checkedAt, source: 'Local candidate, no release channel', sourceKey: 'verSourceCompanion' }, ninja: { status: 'info', checkedAt, source: 'Check the international snapshot in Drafts', sourceKey: 'verSourceNinja' } }
  }
}

class UpdateError extends Error {
  constructor(code, detail = '') {
    super(detail ? `${code}: ${detail}` : code)
    this.code = code
    this.detail = String(detail)
    this.rolledBack = false
  }
}

const errorText = (error) => {
  const value = error?.message || error || 'UNKNOWN_ERROR'
  return String(value).slice(0, 400)
}

const checksumPattern = /^([a-f0-9]{64})\s+\*?(.+?)\s*$/i
export function parseChecksum(text, fileName) {
  if (typeof text !== 'string') return null
  const wanted = String(fileName).split('/').pop().toLowerCase()
  for (const line of text.split(/\r?\n/)) {
    const match = checksumPattern.exec(line.trim())
    if (match && match[2].split('/').pop().toLowerCase() === wanted) return match[1].toLowerCase()
  }
  return null
}

export function cliAssetName(version, platform = process.platform, arch = process.arch) {
  if (!versions(version)) return null
  if (platform === 'win32' && arch === 'x64') return `${CLI_PACKAGE}-${version}-windows-x64.zip`
  if (platform === 'linux' && (arch === 'x64' || arch === 'arm64')) return `${CLI_PACKAGE}-${version}-linux-${arch}.tar.gz`
  if (platform === 'darwin' && (arch === 'x64' || arch === 'arm64')) return `${CLI_PACKAGE}-${version}-macos-${arch}.tar.gz`
  return null
}

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex')

async function fetchBytes(url, { fetcher, signal, timeoutMs = 120000 } = {}) {
  const timeout = AbortSignal.timeout(timeoutMs)
  const response = await fetcher(url, { signal: signal ? AbortSignal.any([timeout, signal]) : timeout, redirect: 'follow' })
  if (!response?.ok) throw new UpdateError('UPDATE_DOWNLOAD_FAILED', `HTTP ${response?.status ?? 0}`)
  return Buffer.from(await response.arrayBuffer())
}

async function defaultExtract(archive, target, { platform, run }) {
  const tar = platform === 'win32' ? join(process.env.SystemRoot || 'C:\\Windows', 'System32', 'tar.exe') : 'tar'
  const response = await run(tar, ['-xf', archive, '-C', target], { timeoutMs: 240000 })
  if (!response?.ok) throw new UpdateError('UPDATE_EXTRACT_FAILED', String(response?.stderr || '').trim().slice(0, 200))
}

async function listFiles(root, prefix = '') {
  const out = new Set()
  for (const entry of await readdir(root, { withFileTypes: true })) {
    const rel = prefix ? `${prefix}/${entry.name}` : entry.name
    if (entry.isDirectory()) for (const child of await listFiles(join(root, entry.name), rel)) out.add(child)
    else out.add(rel)
  }
  return out
}

function hasCliPayload(files) {
  if (!files.has('pob2.exe') || !files.has('cpu_worker.cjs') || !files.has('koffi.node')) return false
  for (const name of files) if (name.startsWith('assets/') && name.length > 'assets/'.length) return true
  return false
}

export function createUpdater({
  pob, brainUpdate, checkVersions, pobBin, appDir, stateDir,
  fetcher = fetch, clock = Date.now, platform = process.platform, arch = process.arch,
  run = execute, extract = defaultExtract, tempRoot = tmpdir(),
} = {}) {
  const directory = appDir || (typeof pobBin === 'string' ? dirname(pobBin) : null)
  const backupRoot = stateDir ? join(stateDir, 'update-backup') : null

  async function updateCli(info, { signal } = {}) {
    if (typeof info?.latest !== 'string' || !versions(info.latest)) throw new UpdateError('UPDATE_VERSION_INVALID')
    if (!directory || !stateDir || !existsSync(directory)) throw new UpdateError('UPDATE_CLI_NOT_CONFIGURED')
    const asset = cliAssetName(info.latest, platform, arch)
    if (!asset) throw new UpdateError('UPDATE_PLATFORM_UNSUPPORTED')
    const base = `${RELEASES_DOWNLOAD}/poe2-v${info.latest}`
    const [sums, archive] = await Promise.all([
      fetchBytes(`${base}/SHA256SUMS.txt`, { fetcher, signal }),
      fetchBytes(`${base}/${asset}`, { fetcher, signal }),
    ])
    signal?.throwIfAborted()
    const expected = parseChecksum(sums.toString('utf8'), asset)
    if (!expected) throw new UpdateError('UPDATE_CHECKSUM_MISSING')
    if (sha256(archive) !== expected) throw new UpdateError('UPDATE_CHECKSUM_MISMATCH')
    const staging = await mkdtemp(join(tempRoot, 'dsh-poe2-cli-'))
    try {
      const archivePath = join(staging, asset)
      await writeFile(archivePath, archive)
      const unpack = join(staging, 'unpack')
      await mkdir(unpack, { recursive: true })
      await extract(archivePath, unpack, { platform, run, signal })
      let root = hasCliPayload(await listFiles(unpack)) ? unpack : null
      if (!root) {
        const entries = await readdir(unpack, { withFileTypes: true })
        if (entries.length === 1 && entries[0].isDirectory()) {
          const inner = join(unpack, entries[0].name)
          if (hasCliPayload(await listFiles(inner))) root = inner
        }
      }
      if (!root) throw new UpdateError('UPDATE_ARCHIVE_INVALID')
      // A running daemon locks the CLI binary and worker files on Windows.
      try { await pob?.run?.(['stop'], { timeoutMs: 10000 }) } catch {}
      const backup = join(backupRoot, 'pob4agents-' + clock().toString(36))
      await mkdir(backupRoot, { recursive: true })
      await cp(directory, backup, { recursive: true, force: true })
      try {
        for (const name of await readdir(root)) await cp(join(root, name), join(directory, name), { recursive: true, force: true })
        if (!existsSync(join(directory, 'pob2.exe'))) throw new UpdateError('UPDATE_VERIFY_FAILED', 'pob2.exe missing after copy')
        const version = await run(join(directory, 'pob2.exe'), ['--version'], { timeoutMs: 30000 })
        const match = /pob2\s+(\d+\.\d+\.\d+)/i.exec(version.stdout || '')
        if (!version.ok || !match || match[1] !== info.latest) throw new UpdateError('UPDATE_VERIFY_FAILED', match ? `binary reports ${match[1]}` : 'version check failed')
      } catch (error) {
        try {
          for (const name of await readdir(directory)) await rm(join(directory, name), { recursive: true, force: true })
          for (const name of await readdir(backup)) await cp(join(backup, name), join(directory, name), { recursive: true, force: true })
        } catch (rollbackError) {
          throw new UpdateError('UPDATE_ROLLBACK_FAILED', errorText(rollbackError))
        }
        const failure = error instanceof UpdateError ? error : new UpdateError('UPDATE_VERIFY_FAILED', errorText(error))
        failure.rolledBack = true
        throw failure
      }
      return { version: info.latest, backup }
    } finally {
      await rm(staging, { recursive: true, force: true }).catch(() => {})
    }
  }

  async function updateEngine(info, { signal } = {}) {
    const data = await pob.run(['update'], { signal, timeoutMs: 900000 })
    const state = typeof data?.state === 'string' ? data.state : ''
    if (!data || data.ok === false || data.networkError || /^degraded_|error|failed|missing/i.test(state)) throw new UpdateError('UPDATE_ENGINE_FAILED', state || String(data?.networkError || data?.userHint || ''))
    const version = data.localPobVersion || data.remotePobVersion || info.latest
    if (state !== 'updated' && version === info.current) throw new UpdateError('UPDATE_ENGINE_UNCHANGED')
    return { version, state, dataVersion: data.dataVersion, treeVersion: data.latestTreeVersion }
  }

  async function updateBrain(info, { signal } = {}) {
    if (typeof brainUpdate !== 'function') throw new UpdateError('UPDATE_BRAIN_NOT_CONFIGURED')
    const failed = ({ response, data } = {}) => !response?.ok || !data || data.ok === false
    let result = await brainUpdate({ signal })
    if (failed(result) && !signal?.aborted) result = await brainUpdate({ signal, cn: true })
    if (failed(result)) {
      const { response, data } = result || {}
      const failedStep = Array.isArray(data?.steps) ? data.steps.find(step => step && step.ok === false) : null
      const detail = [data?.error, failedStep?.stderr || failedStep?.stdout, String(response?.stderr || '').trim().slice(-300)]
        .filter(Boolean).join(' — ') || `exit ${response?.exitCode ?? '?'}`
      throw new UpdateError('UPDATE_BRAIN_FAILED', String(detail).slice(0, 300))
    }
    const { data } = result
    return { version: data.version || info.latest, steps: Array.isArray(data.steps) ? data.steps.length : undefined }
  }

  async function applyUpdates({ signal } = {}) {
    if (typeof checkVersions !== 'function') throw new Error('UPDATE_CHECKER_REQUIRED')
    const report = await checkVersions({ signal })
    signal?.throwIfAborted()
    const items = []
    const push = (key, status, extra = {}) => items.push({ key, status, ...extra })
    for (const key of ['pobCli', 'engine', 'poeBrain']) {
      const info = report?.[key] || {}
      if (info.status === 'current') { push(key, 'current', { from: info.current, to: info.current }); continue }
      if (info.status !== 'update-available') { push(key, 'skipped', { from: info.current, to: info.latest, code: 'UPDATE_SOURCE_UNVERIFIED' }); continue }
      signal?.throwIfAborted()
      try {
        if (key === 'pobCli') {
          const done = await updateCli(info, { signal })
          push(key, 'updated', { from: info.current, to: done.version })
        } else if (key === 'engine') {
          const done = await updateEngine(info, { signal })
          push(key, 'updated', { from: info.current, to: done.version, state: done.state, dataVersion: done.dataVersion, treeVersion: done.treeVersion })
        } else {
          const done = await updateBrain(info, { signal })
          push(key, 'updated', { from: info.current, to: done.version })
        }
      } catch (error) {
        if (signal?.aborted || error?.name === 'AbortError') throw error
        const known = error?.code && KNOWN_CODES.has(error.code)
        const fallback = key === 'pobCli' ? 'UPDATE_DOWNLOAD_FAILED' : key === 'engine' ? 'UPDATE_ENGINE_FAILED' : 'UPDATE_BRAIN_FAILED'
        push(key, 'failed', { from: info.current, to: info.latest, code: known ? error.code : fallback, message: errorText(error), rolledBack: error?.rolledBack === true })
      }
    }
    signal?.throwIfAborted()
    let check = null
    try { check = await checkVersions({ signal }) } catch {}
    return { ranAt: clock(), items, check }
  }

  return { applyUpdates, updateCli, updateEngine, updateBrain }
}
