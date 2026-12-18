import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { createOperations, memoryState, fileState, withInputFile } from '../operations.js'

const UNTITLED = { code: 'fixture-share', summary: { build: { level: 67 } }, provenance: { realm: 'cn', engineBuild: 'fixture' } }

test('legacy character reader returns only the permitted WeGame URL and bounds the file', async () => {
  const { legacyCharacterSource } = await import('../runtime.js')
  const root = await mkdtemp(join(tmpdir(), 'companion-source-'))
  const file = join(root, 'character.json')
  const load = legacyCharacterSource(file)
  const shareUrl = 'https://www.wegame.com.cn/example?private=fixture'
  try {
    await assert.rejects(load(), { message: 'LEGACY_CHARACTER_MISSING' })
    const write = (value) => writeFile(file, JSON.stringify(value), { encoding: 'utf8' })
    await write({ shareUrl, slot: 'main' })
    assert.equal(await load(), shareUrl)
    for (const value of [{ shareUrl: 'https://pobb.in/example' }, { shareUrl: 'https://wegame.com.cn@localhost/private' }, { shareUrl: 'http://wegame.com.cn/example' }, { shareUrl: 'x'.repeat(17000) }]) {
      await write(value)
      await assert.rejects(load(), { message: 'LEGACY_CHARACTER_INVALID' })
    }
    await writeFile(file, 'not json', 'utf8')
    await assert.rejects(load(), { message: 'LEGACY_CHARACTER_INVALID' })
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('legacy bootstrap coalesces, does not inherit corrections or expose a source, and retains snapshots', async () => {
  let now = 100, sourceReads = 0, fail = false
  const source = 'https://www.wegame.com.cn/example?private=fixture'
  const calls = []
  const operations = createOperations({ clock: () => now, runners: {
    legacySource: async () => { sourceReads++; if (fail) throw new Error('LEGACY_CHARACTER_MISSING'); return source },
    refresh: async (input) => { calls.push(input); return { ...UNTITLED, warnings: [`Source: ${input.source}`] } },
  } })
  assert.equal((await operations.getStatus()).legacyConfigured, true)
  const boot = operations.start('refreshLegacyCharacter', { onlyIfEmpty: true, source: 'ignored', correctionsMode: 'legacy' })
  assert.equal(operations.start('refreshLegacyCharacter', { onlyIfEmpty: true }).id, boot.id)
  const imported = (await operations.wait(boot.id)).result
  assert.deepEqual(calls, [{ source, correctionsMode: 'asImported' }])
  assert.equal(imported.provenance.characterSource, 'legacy')
  assert.doesNotMatch(JSON.stringify(imported), /private=fixture|fixture-share/)
  assert.deepEqual(imported.warnings, ['Source: [source omitted]'])
  now = 200
  const skip = await operations.wait(operations.start('refreshLegacyCharacter', { onlyIfEmpty: true }).id)
  assert.equal(skip.result.provenance.importedAt, 100)
  assert.equal(sourceReads, 1)
  fail = true
  const failed = await operations.wait(operations.start('refreshLegacyCharacter', {}).id)
  assert.equal(failed.error, 'LEGACY_CHARACTER_MISSING')
  assert.deepEqual((await operations.getStatus()).provenance, { ...imported.provenance, readAt: 200 })
  const manual = await operations.refreshCharacter({ source: 'manual' })
  assert.equal(manual.provenance.characterSource, 'manual')
  const after = await operations.wait(operations.start('refreshLegacyCharacter', { onlyIfEmpty: true }).id)
  assert.equal(after.result.provenance.characterSource, 'manual')
  assert.equal(sourceReads, 2)
})

test('failed correction keeps prior verified baseline', async () => {
  const state = memoryState()
  let fail = false
  const operations = createOperations({ state, runners: { refresh: async () => {
    if (fail) throw new Error('correction failed')
    return UNTITLED
  } } })
  const first = await operations.refreshCharacter({})
  fail = true
  await assert.rejects(operations.refreshCharacter({}), /correction failed/)
  assert.equal((await operations.getStatus()).provenance.baselineId, first.provenance.baselineId)
  assert.equal((await state.read()).baseline.code, 'fixture-share')
  assert.equal(JSON.stringify(first).includes('fixture-share'), false)
})

test('read does not advance importedAt or create a new baseline', async () => {
  let now = 100
  const operations = createOperations({ runners: { refresh: async () => UNTITLED }, clock: () => now })
  const first = await operations.refreshCharacter({})
  now = 200
  const second = await operations.getStatus()
  assert.equal(second.provenance.baselineId, first.provenance.baselineId)
  assert.equal(second.provenance.importedAt, 100)
  assert.equal(second.provenance.readAt, 200)
  const unchanged = await operations.refreshCharacter({})
  assert.equal(unchanged.provenance.baselineId, first.provenance.baselineId)
  assert.equal(unchanged.provenance.importedAt, 200)
})

test('character roster keeps several imports, switches the baseline, renames and validates names', async () => {
  let now = 100
  const operations = createOperations({ clock: () => now, runners: { refresh: async (input) => ({
    code: `code-${input.source}`,
    summary: { build: { level: input.source === 'source-a' ? 60 : 70, className: 'Monk', classNameZh: '武僧' } },
    provenance: { realm: 'cn', engineBuild: 'fixture' },
  }) } })
  const first = await operations.refreshCharacter({ source: 'source-a', name: ' 行者甲 ' })
  assert.deepEqual(first.characters.map(c => [c.name, c.active, c.level]), [['行者甲', true, 60]])
  now = 200
  const second = await operations.refreshCharacter({ source: 'source-b', name: '行者乙', newCharacter: true })
  assert.deepEqual(second.characters.map(c => [c.name, c.active, c.level, c.classNameZh]), [['行者乙', true, 70, '武僧'], ['行者甲', false, 60, '武僧']])
  const again = await operations.refreshCharacter({ source: 'source-a' })
  assert.equal(again.characters.length, 2)
  assert.equal(again.characters.find(c => c.name === '行者甲').level, 60)
  assert.equal(again.characters.find(c => c.name === '行者乙').active, false)
  const firstRow = again.characters.find(c => c.name === '行者甲')
  const switched = await operations.wait(operations.start('switchCharacter', { id: firstRow.id }).id)
  assert.equal(switched.status, 'completed')
  assert.equal(switched.result.provenance.baselineId, first.provenance.baselineId)
  assert.deepEqual(switched.result.characters.map(c => [c.name, c.active]), [['行者乙', false], ['行者甲', true]])
  const bad = await operations.wait(operations.start('renameCharacter', { id: firstRow.id, name: '  ' }).id)
  assert.equal(bad.status, 'failed')
  assert.equal(bad.error, 'INVALID_CHARACTER_NAME')
  const missing = await operations.wait(operations.start('switchCharacter', { id: 'nope' }).id)
  assert.equal(missing.status, 'failed')
  assert.equal(missing.error, 'CHARACTER_NOT_FOUND')
  const renamed = await operations.wait(operations.start('renameCharacter', { id: firstRow.id, name: '新名字' }).id)
  assert.equal(renamed.status, 'completed')
  assert.deepEqual(renamed.result.characters.map(c => c.name), ['行者乙', '新名字'])
  for (let index = 2; index < 12; index++) await operations.refreshCharacter({ source: `source-${index}`, newCharacter: true })
  const full = await operations.wait(operations.start('refreshCharacter', { source: 'source-overflow', newCharacter: true }).id)
  assert.equal(full.status, 'failed')
  assert.equal(full.error, 'CHARACTER_LIMIT_REACHED')
  assert.equal((await operations.getStatus()).characters.length, 12)
})

test('cancel state describes whether runner actually stopped', async () => {
  const deferred = Promise.withResolvers()
  const operations = createOperations({ actions: { probe: async () => deferred.promise } })
  const first = operations.start('probe', {})
  const second = operations.start('probe', {})
  assert.equal(operations.cancel(second.id).status, 'cancelled')
  await Promise.resolve()
  assert.equal(operations.cancel(first.id).status, 'cancelling')
  assert.equal(operations.status(first.id).status, 'cancelling')
  deferred.resolve({ value: 1 })
  await operations.drain()
  assert.equal(operations.status(first.id).status, 'completed')
  assert.equal(operations.status(first.id).cancelRequested, true)
})

test('equipment input over 400 characters is not sent in argv', async () => {
  const equipment = '测试词缀'.repeat(160)
  let received
  await withInputFile(equipment, async (file) => {
    received = file
    assert.equal(await readFile(file, 'utf8'), equipment)
    assert.equal(file.includes(equipment), false)
  })
  await assert.rejects(readFile(received), { code: 'ENOENT' })
})

test('file state persists in its own directory and fails closed on invalid v1', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-test-'))
  try {
    const state = fileState(root)
    await state.update((prev) => ({ ...prev, baseline: UNTITLED }))
    assert.deepEqual((await fileState(root).read()).baseline, UNTITLED)
    await assert.rejects(state.update(() => ({ schema: 2 })), /schema/)
    assert.deepEqual((await state.read()).baseline, UNTITLED)
  } finally { await rm(root, { recursive: true, force: true }) }
})

test('opt-in role migration remembers the verified source privately and restores it without the old file', async () => {
  const root = await mkdtemp(join(tmpdir(), 'companion-source-restore-'))
  const source = 'https://www.wegame.com.cn/example?private=fixture'
  let opened = 0, attempts = 0
  const refresh = async input => {
    assert.equal(input.source,source)
    assert.equal(input.correctionsMode,'asImported')
    if (++attempts === 1) throw new Error('IMPORT_FAILED')
    return {...UNTITLED, warnings:[source]}
  }
  try {
    const state = fileState(root)
    const sessions = () => createOperations({state:fileState(root),runners:{refresh,retainLegacySource:true,legacySource:async()=>{
      if (opened++ > 1) throw new Error('LEGACY_CHARACTER_MISSING')
      return source
    }}})
    const first = sessions()
    assert.equal((await first.wait(first.start('refreshLegacyCharacter',{}).id)).error,'IMPORT_FAILED')
    assert.equal((await state.read()).character,undefined)
    const imported=await first.wait(first.start('refreshLegacyCharacter',{}).id)
    assert.equal(imported.status,'completed',imported.error)
    assert.doesNotMatch(JSON.stringify(imported),/private=fixture/)
    const second=createOperations({state:fileState(root),runners:{refresh,retainLegacySource:true}})
    assert.equal((await second.getStatus()).legacyConfigured,true)
    assert.equal((await second.wait(second.start('refreshLegacyCharacter',{}).id)).status,'completed')
    assert.equal(opened,2)
  } finally { await rm(root, { recursive:true,force:true }) }
})

test('a correction only fills absent fields after checking bound source and effective config', async () => {
  const { characterRunner, characterSourceId } = await import('../runtime.js')
  const source='https://wegame.com.cn/example?build=test'
  const values={'questAct 1Reward':true,resistancePenalty:-60}
  const edits=[]
  const pob={
    async load(){return {}},
    async spec(spec){edits.push(spec); Object.assign(values,spec.configVars)},
    async run([action]){return action==='config'?{inputs:values}:{groups:[]}},
    async summary(){return {build:{level:67}}},
    async export(){return {code:'copied'}},
  }
  const corrections={'questAct 1Reward':true,'questAct 2Reward':'choice',resistancePenalty:-60}
  const run=characterRunner(pob,{corrections,correctionSourceId:characterSourceId(source),requireCorrectionSource:true})
  await assert.rejects(run({source:'eJOther',correctionsMode:'legacy'}),/CORRECTION_PROFILE_SOURCE_MISMATCH/)
  assert.deepEqual(edits,[])
  const out=await run({source,correctionsMode:'legacy'})
  assert.deepEqual(edits,[{configVars:{'questAct 2Reward':'choice'}}])
  assert.deepEqual(out.correctionLayer,{mode:'legacy',confirmed:corrections,alreadyPresent:['questAct 1Reward','resistancePenalty'],applied:['questAct 2Reward']})
  values['questAct 2Reward']='in-game alternative'
  await assert.rejects(run({source,correctionsMode:'legacy'}),/CORRECTION_PROFILE_CONFLICT/)
  assert.equal(edits.length,1)
})

test('acknowledged import warnings persist on the active character and stay separate per character', async () => {
  const operations = createOperations({ runners: { refresh: async (input) => ({
    code: `code-${input.source}`,
    summary: { build: { level: 60, className: 'Monk' } },
    warnings: ['warning-a', 'warning-b'],
    provenance: { realm: 'cn', engineBuild: 'fixture' },
  }) } })
  const first = await operations.refreshCharacter({ source: 'source-a', name: '行者甲' })
  assert.deepEqual(first.acknowledgedWarnings, [])
  const acked = await operations.wait(operations.start('acknowledgeWarnings', { warnings: ['warning-a', 'warning-a'] }).id)
  assert.equal(acked.status, 'completed')
  assert.deepEqual(acked.result.acknowledgedWarnings, ['warning-a'])
  const second = await operations.refreshCharacter({ source: 'source-b', name: '行者乙', newCharacter: true })
  assert.deepEqual(second.acknowledgedWarnings, [])
  const secondAck = await operations.wait(operations.start('acknowledgeWarnings', { warnings: ['warning-b'] }).id)
  assert.deepEqual(secondAck.result.acknowledgedWarnings, ['warning-b'])
  const back = await operations.wait(operations.start('switchCharacter', { id: first.characters[0].id }).id)
  assert.deepEqual(back.result.acknowledgedWarnings, ['warning-a'])
  const empty = await operations.wait(operations.start('acknowledgeWarnings', { warnings: [] }).id)
  assert.equal(empty.status, 'completed')
  assert.deepEqual(empty.result.acknowledgedWarnings, ['warning-a'])
  const invalid = await operations.wait(operations.start('acknowledgeWarnings', { warnings: 'nope' }).id)
  assert.equal(invalid.status, 'completed')
})

test('wegame share URLs resolve the refreshed character name without failing the import', async () => {
  const { wegameShareCode, fetchWegameCharacterName } = await import('../runtime.js')
  const share = 'https://www.wegame.com.cn/helper/poe2/#/share/AbCdEf0123456789'
  assert.equal(wegameShareCode(share), 'AbCdEf0123456789')
  assert.equal(wegameShareCode('https://www.wegame.com.cn/example?private=fixture'), null)
  assert.equal(wegameShareCode('http://www.wegame.com.cn/helper/poe2/#/share/AbCdEf0123456789'), null)
  assert.equal(wegameShareCode('https://pobb.in/abc'), null)
  let calls = []
  const fake = (payload) => async (url, init) => {
    calls.push({ url, init, body: JSON.parse(init.body) })
    return { ok: true, json: async () => payload }
  }
  assert.equal(await fetchWegameCharacterName(share, { fetchImpl: fake({ result: { error_code: 0 }, role: { name: ' 一拳打出舍利子 ' } }), retryDelays: [0] }), '一拳打出舍利子')
  assert.equal(calls.length, 1)
  assert.equal(calls[0].url, 'https://www.wegame.com.cn/api/v1/wegame.pallas.poe2.Profile/GetRoleInfo')
  assert.deepEqual(calls[0].body, { share_code: 'AbCdEf0123456789', area: 0, from_src: 'poe2_helper' })
  assert.equal(calls[0].init.method, 'POST')
  calls = []
  let n = 0
  const retry = async () => {
    calls.push(1)
    return ++n === 1
      ? { ok: true, json: async () => ({ result: { error_code: 8000014 } }) }
      : { ok: true, json: async () => ({ result: { error_code: 0 }, role: { name: '第二次' } }) }
  }
  assert.equal(await fetchWegameCharacterName(share, { fetchImpl: retry, retryDelays: [0, 0] }), '第二次')
  assert.equal(calls.length, 2)
  assert.equal(await fetchWegameCharacterName(share, { fetchImpl: fake({ result: { error_code: 123 }, role: { name: 'x' } }), retryDelays: [0] }), null)
  assert.equal(await fetchWegameCharacterName(share, { fetchImpl: async () => { throw new Error('offline') }, retryDelays: [0] }), null)
  assert.equal(await fetchWegameCharacterName(share, { fetchImpl: fake({ result: {}, role: { name: 'a'.repeat(30) } }), retryDelays: [0] }), null)
  let untouched = 0
  assert.equal(await fetchWegameCharacterName('https://pobb.in/abc', { fetchImpl: async () => { untouched++; return { ok: true, json: async () => ({}) } }, retryDelays: [0] }), null)
  assert.equal(untouched, 0)
})

test('fresh refresh fills the game character name while keeping manual names', async () => {
  let gameName = '一拳打出舍利子'
  const operations = createOperations({ runners: { refresh: async () => ({
    code: `code-${gameName}`,
    summary: { build: { level: 70, className: 'Monk', classNameZh: '武僧' } },
    provenance: { realm: 'cn', engineBuild: 'fixture' },
    characterName: gameName,
  }) } })
  const first = await operations.refreshCharacter({ source: 'source-a' })
  assert.equal(first.characters[0].name, '一拳打出舍利子')
  gameName = '改名后的角色'
  const again = await operations.refreshCharacter({ source: 'source-a' })
  assert.equal(again.characters.length, 1)
  assert.equal(again.characters[0].name, '改名后的角色')
  const renamed = await operations.wait(operations.start('renameCharacter', { id: again.characters[0].id, name: '我的备注' }).id)
  assert.equal(renamed.result.characters[0].name, '我的备注')
  gameName = '不会覆盖的'
  const third = await operations.refreshCharacter({ source: 'source-a' })
  assert.equal(third.characters[0].name, '我的备注')
  const explicit = await operations.refreshCharacter({ source: 'source-a', name: '手动优先' })
  assert.equal(explicit.characters[0].name, '手动优先')
  const invalid = createOperations({ runners: { refresh: async () => ({ ...UNTITLED, characterName: '\u0000bad' }) } })
  const ignored = await invalid.refreshCharacter({ source: 'source-invalid' })
  assert.equal(ignored.characters[0].name, null)
})

test('characterRunner exposes a resolved game name without changing the baseline', async () => {
  const { characterRunner } = await import('../runtime.js')
  const source = 'https://www.wegame.com.cn/helper/poe2/#/share/AbCdEf0123456789'
  const pob = {
    async load() { return {} },
    async summary() { return { build: { level: 67 } } },
    async run() { return { groups: [] } },
    async export() { return { code: 'copied' } },
  }
  let seen
  const out = await characterRunner(pob, { resolveCharacterName: async (value) => { seen = value; return ' 一拳打出舍利子 ' } })({ source })
  assert.equal(seen, source)
  assert.equal(out.characterName, '一拳打出舍利子')
  const none = await characterRunner(pob, { resolveCharacterName: async () => null })({ source })
  assert.equal(Object.hasOwn(none, 'characterName'), false)
})
