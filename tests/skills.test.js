import test from 'node:test'
import assert from 'node:assert/strict'
import { characterRunner, skillRunner, skillListRunner, skillChoices } from '../runtime.js'
import { createOperations, memoryState } from '../operations.js'

function rawSkills(main = 9) {
  const details = [
    { groupIndex: 9, isMainGroup: main === 9, name: 'Snipe', nameZh: '狙击', skillId: 'SnipePlayer', level: 14 },
    { groupIndex: 10, isMainGroup: main === 10, name: 'Ice Shot', nameZh: '冰霜射击', skillId: 'IceShotPlayer', level: 14 },
    { groupIndex: 12, isMainGroup: false, name: 'Dagger Stab', nameZh: '匕首突刺', skillId: 'DaggerStabPlayer', level: 1 },
    { groupIndex: 13, isMainGroup: false, name: 'Thorns', nameZh: '荆棘', skillId: 'ThornsPlayer', level: 1 },
  ]
  return {
    ok: true,
    game: 'poe2',
    mainSocketGroup: main,
    groups: [
      { index: 9, enabled: true, slotEnabled: true, label: 'Snipe', displayLabelZh: '狙击', mainActiveSkill: 1, skills: [], gems: [] },
      { index: 10, enabled: true, slotEnabled: true, label: 'Ice Shot', displayLabelZh: '冰霜射击', mainActiveSkill: 1, skills: [], gems: [] },
      { index: 12, enabled: true, slotEnabled: true, label: 'Dagger Stab', displayLabelZh: '匕首突刺', mainActiveSkill: 1, skills: [], gems: [] },
      { index: 13, enabled: true, slotEnabled: true, label: 'Thorns', displayLabelZh: 'Thorns', mainActiveSkill: 1, skills: [], gems: [] },
      { index: 14, enabled: false, slotEnabled: true, label: 'Disabled', displayLabelZh: '禁用', skills: [], gems: [] },
    ],
    activeSkillDetails: details,
  }
}

function fakePob({ noop = false, mutateOnNoop = false, initialMain = 9 } = {}) {
  let main = initialMain
  const calls = []
  const pob = {
    async load(source) { calls.push(['load', source]); return {} },
    async run(args, opts) {
      calls.push(['run', args.slice()])
      if (args[0] === 'skills') return rawSkills(main)
      if (args[0] === 'what-if' && args[1] === 'skill') {
        const target = Number(args[args.indexOf('--main-socket-group') + 1])
        if (noop) {
          const error = new Error('POE2-NO-OP')
          error.code = 'POE2-NO-OP'
          if (mutateOnNoop) main = target
          throw error
        }
        main = target
        return { applied: true }
      }
      throw new Error(`unexpected pob2 command: ${args.join(' ')}`)
    },
    async summary() {
      return {
        ok: true,
        primaryDpsKey: 'CombinedDPS',
        primaryDps: main === 10 ? 10953.25 : 5121.4,
        build: { level: 70, className: 'Monk' },
        coreStats: { Life: 1040, EnergyShield: 113 },
        versionStamp: { pob2Version: '0.26.0', gamePatch: '1.0.0', treeVersion: '1_0' },
      }
    },
    async export() { return { code: `code-${main}` } },
  }
  return { pob, calls, main: () => main }
}

test('skillChoices keeps enabled groups, prefers localized names and marks the current main skill', () => {
  const skills = skillChoices(rawSkills(9))
  assert.deepEqual(skills, [
    { index: 9, name: '狙击', nameEn: 'Snipe', main: true },
    { index: 10, name: '冰霜射击', nameEn: 'Ice Shot', main: false },
    { index: 12, name: '匕首突刺', nameEn: 'Dagger Stab', main: false },
    { index: 13, name: '荆棘', nameEn: 'Thorns', main: false },
  ])
  assert.deepEqual(skillChoices({}), [])
})

test('skillListRunner loads the character and returns the switchable skill list', async () => {
  const { pob, calls } = fakePob()
  const out = await skillListRunner(pob)({ source: 'fixture-code' })
  assert.equal(out.skills.length, 4)
  assert.equal(calls[0][0], 'load')
  assert.deepEqual(calls[1][1], ['skills', '--target', 'compare'])
  await assert.rejects(skillListRunner(pob)({ source: '' }), /NO_BASELINE/)
})

test('skillRunner skips the no-op CLI call, switches groups and reports the recalculated card', async () => {
  const { pob, calls } = fakePob()
  const run = skillRunner(pob)
  await assert.rejects(run({ source: 'fixture-code', groupIndex: 0 }), /INVALID_SKILL_GROUP/)
  await assert.rejects(run({ source: 'fixture-code', groupIndex: 1.5 }), /INVALID_SKILL_GROUP/)
  await assert.rejects(run({ source: '', groupIndex: 9 }), /NO_BASELINE/)
  await assert.rejects(run({ source: 'fixture-code', groupIndex: 99 }), /SKILL_GROUP_NOT_FOUND/)
  await assert.rejects(run({ source: 'fixture-code', groupIndex: 14 }), /SKILL_GROUP_NOT_FOUND/)

  const same = await run({ source: 'fixture-code', groupIndex: 9 })
  assert.equal(same.code, 'code-9')
  assert.equal(same.summary.card.selectedSkill, '狙击')
  assert.equal(same.summary.card.selectedSkillId, 'SnipePlayer')
  assert.equal(calls.filter(call => call[1]?.[0] === 'what-if').length, 0)

  const switched = await run({ source: 'fixture-code', groupIndex: 10 })
  const whatIf = calls.filter(call => call[1]?.[0] === 'what-if')
  assert.equal(whatIf.length, 1)
  assert.deepEqual(whatIf[0][1], ['what-if', 'skill', '--main-socket-group', '10', '--target', 'compare', '--apply'])
  assert.equal(switched.code, 'code-10')
  assert.equal(switched.summary.primaryDps, 10953.25)
  assert.equal(switched.summary.card.selectedSkill, '冰霜射击')
  assert.equal(switched.summary.card.selectedSkillId, 'IceShotPlayer')
  assert.deepEqual(switched.skills.map(item => [item.index, item.main]), [[9, false], [10, true], [12, false], [13, false]])
})

test('skillRunner accepts POE2-NO-OP when the target became main and fails when it did not', async () => {
  const tolerated = fakePob({ noop: true, mutateOnNoop: true })
  const switched = await skillRunner(tolerated.pob)({ source: 'fixture-code', groupIndex: 10 })
  assert.equal(switched.code, 'code-10')
  assert.equal(switched.summary.card.selectedSkill, '冰霜射击')

  const stuck = fakePob({ noop: true, mutateOnNoop: false })
  await assert.rejects(skillRunner(stuck.pob)({ source: 'fixture-code', groupIndex: 10 }), /SKILL_SWITCH_FAILED/)
})

test('characterRunner exposes the current skill list with the imported snapshot', async () => {
  const { pob } = fakePob()
  pob.run = async (args) => {
    if (args[0] === 'config') return { inputs: {} }
    if (args[0] === 'skills') return rawSkills(9)
    throw new Error(`unexpected ${args.join(' ')}`)
  }
  const out = await characterRunner(pob, { resolveCharacterName: async () => null })({ source: 'fixture-code', correctionsMode: 'asImported' })
  assert.deepEqual(out.skills, [
    { index: 9, name: '狙击', nameEn: 'Snipe', main: true },
    { index: 10, name: '冰霜射击', nameEn: 'Ice Shot', main: false },
    { index: 12, name: '匕首突刺', nameEn: 'Dagger Stab', main: false },
    { index: 13, name: '荆棘', nameEn: 'Thorns', main: false },
  ])
})

function skillRunners() {
  const skills = skillChoices(rawSkills(9))
  const nextSkills = skillChoices(rawSkills(10))
  const state = memoryState()
  const calls = { list: 0, select: [] }
  const summary = {
    ok: true,
    primaryDps: 5121.4,
    card: {
      build: { level: 70, className: 'Monk' },
      values: { dps: 5121.4, spirit: 0 },
      alerts: [],
      selectedSkill: '狙击',
      selectedSkillId: 'SnipePlayer',
    },
  }
  const nextSummary = {
    ...summary,
    primaryDps: 10953.25,
    card: { ...summary.card, values: { ...summary.card.values, dps: 10953.25 }, selectedSkill: '冰霜射击', selectedSkillId: 'IceShotPlayer' },
  }
  const runners = {
    refresh: async () => ({
      code: 'code-1',
      summary,
      skills,
      warnings: ['keep this warning'],
      correctionLayer: { mode: 'legacy', confirmed: { 'questAct 1Reward': true }, alreadyPresent: [], applied: ['questAct 1Reward'], rewardsManaged: true },
      provenance: { realm: 'cn', engine: 'pob2', engineBuild: 'fixture', gamePatch: '1.0.0', dataVersion: '1_0', scenario: 'legacy-corrected' },
    }),
    listSkills: async (input) => { calls.list++; assert.deepEqual(input, { source: 'code-1' }); return { skills } },
    selectSkill: async (input) => {
      calls.select.push(input)
      assert.deepEqual(input, { source: 'code-1', groupIndex: 10 })
      return { code: 'code-2', summary: nextSummary, skills: nextSkills }
    },
  }
  const operations = createOperations({ state, runners, clock: () => 500 })
  return { operations, state, calls, skills, nextSkills, nextSummary }
}

test('listSkills lazily caches the menu for the active baseline and rejects stale ids', async () => {
  const { operations, calls } = skillRunners()
  const imported = await operations.refreshCharacter({ source: 'https://example.invalid/build', name: '行者甲' })
  const baselineId = imported.provenance.baselineId
  assert.equal(imported.skills.length, 4)
  // The supplied refresh snapshot already carries skills, so listing is a no-op.
  const cached = await operations.wait(operations.start('listSkills', { baselineId }).id)
  assert.equal(cached.status, 'completed', cached.error)
  assert.equal(calls.list, 0)

  const fresh = skillRunners()
  const lazy = createOperations({
    state: fresh.state,
    runners: {
      refresh: async () => ({
        code: 'code-1',
        summary: { ok: true, card: { build: { level: 70, className: 'Monk' }, values: { dps: 1 }, selectedSkill: '狙击' } },
        provenance: { realm: 'cn', engine: 'pob2', engineBuild: 'fixture', gamePatch: '1.0.0', dataVersion: '1_0', scenario: 'as-imported' },
      }),
      listSkills: async (input) => { fresh.calls.list++; assert.deepEqual(input, { source: 'code-1' }); return { skills: fresh.skills } },
    },
    clock: () => 500,
  })
  const started = await lazy.refreshCharacter({ source: 'https://example.invalid/build' })
  assert.equal(started.skills, null)
  const first = lazy.start('listSkills', { baselineId: started.provenance.baselineId })
  const firstOut = await lazy.wait(first.id)
  assert.equal(firstOut.status, 'completed', firstOut.error)
  assert.deepEqual(firstOut.result.skills, fresh.skills)
  const secondOut = await lazy.wait(lazy.start('listSkills', { baselineId: firstOut.result.provenance.baselineId }).id)
  assert.equal(secondOut.status, 'completed', secondOut.error)
  assert.equal(fresh.calls.list, 1)

  const stale = await lazy.wait(lazy.start('listSkills', { baselineId: 'not-the-current-id' }).id)
  assert.equal(stale.status, 'failed')
  assert.equal(stale.error, 'BASELINE_CHANGED')
  const invalidSkills = await fresh.state.update((prev) => ({ ...prev, baseline: { ...prev.baseline, skills: [{ index: 1, name: '', nameEn: 'x', main: false }] } })).catch(error => error)
  assert.match(String(invalidSkills?.message || ''), /schema/)
})

test('selectSkill keeps the current snapshot for a no-op and persists a switched baseline while preserving metadata', async () => {
  const { operations, state, calls, nextSkills } = skillRunners()
  const imported = await operations.refreshCharacter({ source: 'https://example.invalid/build', name: '行者甲' })
  await operations.wait(operations.start('acknowledgeWarnings', { warnings: ['keep this warning'] }).id)
  const before = await operations.getStatus()
  const baselineId = before.provenance.baselineId
  const rosterBefore = before.characters[0]
  assert.equal(before.skills[0].name, '狙击')

  const noop = await operations.wait(operations.start('selectSkill', { baselineId, groupIndex: 9 }).id)
  assert.equal(noop.status, 'completed', noop.error)
  assert.equal(calls.select.length, 0)
  assert.equal(noop.result.provenance.baselineId, baselineId)

  const bad = await operations.wait(operations.start('selectSkill', { baselineId, groupIndex: 0 }).id)
  assert.equal(bad.status, 'failed')
  assert.equal(bad.error, 'INVALID_SKILL_GROUP')
  const unknown = await operations.wait(operations.start('selectSkill', { baselineId, groupIndex: 99 }).id)
  assert.equal(unknown.status, 'failed')
  assert.equal(unknown.error, 'SKILL_GROUP_NOT_FOUND')
  const stale = await operations.wait(operations.start('selectSkill', { baselineId: 'other', groupIndex: 10 }).id)
  assert.equal(stale.status, 'failed')
  assert.equal(stale.error, 'BASELINE_CHANGED')

  const switched = await operations.wait(operations.start('selectSkill', { baselineId, groupIndex: 10 }).id)
  assert.equal(switched.status, 'completed', switched.error)
  assert.equal(calls.select.length, 1)
  assert.equal(switched.result.provenance.baselineId !== baselineId, true)
  assert.equal(switched.result.data.card.selectedSkill, '冰霜射击')
  assert.equal(switched.result.data.card.values.dps, 10953.25)
  assert.deepEqual(switched.result.skills, nextSkills)
  assert.equal(switched.result.provenance.importedAt, before.provenance.importedAt)
  assert.equal(switched.result.provenance.scenario, before.provenance.scenario)
  assert.deepEqual(switched.result.corrections, { alreadyPresent: 0, applied: 1 })
  assert.equal(switched.result.warnings.length, 1)
  assert.deepEqual(switched.result.acknowledgedWarnings, ['keep this warning'])
  assert.equal(switched.result.characters[0].name, rosterBefore.name)
  assert.equal(switched.result.characters[0].sourceHash, rosterBefore.sourceHash)
  const saved = await state.read()
  assert.equal(saved.baseline.code, 'code-2')
  assert.deepEqual(saved.baseline.skills, nextSkills)
  assert.equal(saved.roster[0].baseline.code, 'code-2')
})

test('selectSkill reuses cached skill snapshots without calling the CLI again', async () => {
  const { operations, state, calls } = skillRunners()
  const imported = await operations.refreshCharacter({ source: 'https://example.invalid/build', name: '行者甲' })
  const firstId = imported.provenance.baselineId
  const first = await operations.wait(operations.start('selectSkill', { baselineId: firstId, groupIndex: 10 }).id)
  assert.equal(first.status, 'completed', first.error)
  assert.equal(calls.select.length, 1)
  const secondId = first.result.provenance.baselineId
  assert.notEqual(secondId, firstId)
  assert.equal('skillCache' in first.result.characters[0], false)
  assert.equal('skillCache' in first.result, false)
  const saved = await state.read()
  assert.deepEqual(Object.keys(saved.roster[0].skillCache).sort(), ['10', '9'])
  assert.equal(saved.roster[0].skillCache['9'].code, 'code-1')
  assert.equal(saved.roster[0].skillCache['10'].code, 'code-2')
  assert.equal(saved.roster[0].skillCache['9'].summary.card.selectedSkill, '狙击')
  assert.equal(saved.roster[0].skillCache['10'].summary.card.selectedSkill, '冰霜射击')

  const back = await operations.wait(operations.start('selectSkill', { baselineId: secondId, groupIndex: 9 }).id)
  assert.equal(back.status, 'completed', back.error)
  assert.equal(calls.select.length, 1)
  assert.equal(back.result.provenance.baselineId, firstId)
  assert.equal(back.result.data.card.selectedSkill, '狙击')
  assert.equal(back.result.data.card.values.dps, 5121.4)
  assert.deepEqual(back.result.skills.map(item => [item.index, item.main]), [[9, true], [10, false], [12, false], [13, false]])
  const again = await operations.wait(operations.start('selectSkill', { baselineId: firstId, groupIndex: 10 }).id)
  assert.equal(again.status, 'completed', again.error)
  assert.equal(calls.select.length, 1)
  assert.equal(again.result.provenance.baselineId, secondId)
  assert.equal(again.result.data.card.selectedSkill, '冰霜射击')
})

test('refreshing a character clears cached skill results', async () => {
  const { operations, state, calls } = skillRunners()
  const imported = await operations.refreshCharacter({ source: 'https://example.invalid/build', name: '行者甲' })
  const switched = await operations.wait(operations.start('selectSkill', { baselineId: imported.provenance.baselineId, groupIndex: 10 }).id)
  assert.equal(switched.status, 'completed', switched.error)
  assert.ok((await state.read()).roster[0].skillCache)
  const character = (await operations.getStatus()).characters[0]
  const refreshed = await operations.refreshCharacter({ characterId: character.id, source: 'https://example.invalid/build' })
  assert.equal(refreshed.skills[0].main, true)
  assert.equal((await state.read()).roster[0].skillCache, undefined)
  const again = await operations.wait(operations.start('selectSkill', { baselineId: refreshed.provenance.baselineId, groupIndex: 10 }).id)
  assert.equal(again.status, 'completed', again.error)
  assert.equal(calls.select.length, 2)
})

test('state rejects malformed cached skill snapshots', async () => {
  const { state } = skillRunners()
  const invalid = await state.update((prev) => ({
    ...prev,
    roster: [{ id: 'x', baseline: { code: 'c', summary: {}, provenance: { baselineId: 'b' } }, skillCache: { 10: { code: '', summary: {} } } }],
  })).catch(error => error)
  assert.match(String(invalid?.message || ''), /schema/)
})
