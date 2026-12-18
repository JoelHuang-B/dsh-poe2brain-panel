import assert from 'node:assert/strict'
import { test } from 'node:test'
import {
  QUEST_REWARDS, QUEST_REWARD_KEYS, normalizeQuestRewards,
  hasQuestRewards, appliedQuestRewards, filterQuestWarnings,
} from '../quest-rewards.js'
import { characterRunner, characterSourceId } from '../runtime.js'
import { createOperations, memoryState } from '../operations.js'

const [MEDALLION, DRAUGHT, MEDICINE, TAWHOAS, TASALIOS, NGAMAHUS, GODDESS, PILLARS] = QUEST_REWARD_KEYS
const WEGAME_WARNING = 'WeGame GetTalentTree returned null skill_overrides for 7 campaign choice quest reward(s); verify choices on the Config tab: Tattoo of Ngamahu'
const option = (key, index = 0) => QUEST_REWARDS.find(entry => entry.key === key).options[index]

function fakePob(initial) {
  const values = { ...initial }
  const edits = []
  const calls = []
  return {
    values, edits, calls,
    pob: {
      async load(source) { calls.push(['load', source]); return { warnings: [WEGAME_WARNING, 'keep this warning'] } },
      async run(args) {
        calls.push(['run', args[0]])
        if (args[0] === 'config') return { inputs: { ...values }, vars: {} }
        if (args[0] === 'skills') return { activeSkillDetails: [], groups: [], mainSocketGroup: 0 }
        return {}
      },
      async spec(spec, target) { edits.push({ spec, target }); Object.assign(values, spec.configVars) },
      async summary() { return { build: { level: 70 }, versionStamp: { pob2Version: 'fixture', gamePatch: '1.0.0', treeVersion: '1_0' } } },
      async export() { return { code: 'exported-code' } },
    },
  }
}

test('quest reward definitions match PoB2 options and validation rejects invalid selections', () => {
  assert.equal(QUEST_REWARDS.length, 8)
  assert.deepEqual(QUEST_REWARDS.map(entry => entry.options.length), [2, 3, 2, 2, 2, 2, 2, 7])
  const chosen = { [TAWHOAS]: option(TAWHOAS, 0), [PILLARS]: option(PILLARS, 6) }
  assert.deepEqual(normalizeQuestRewards(chosen), chosen)
  assert.throws(() => normalizeQuestRewards(null), /QUEST_REWARDS_REQUIRED/)
  assert.throws(() => normalizeQuestRewards({}), /QUEST_REWARDS_REQUIRED/)
  assert.deepEqual(normalizeQuestRewards({ [TAWHOAS]: '', [GODDESS]: null }, { allowEmpty: true }), {})
  assert.deepEqual(normalizeQuestRewards(null, { allowEmpty: true }), {})
  assert.throws(() => normalizeQuestRewards([]), /INVALID_QUEST_REWARDS/)
  assert.throws(() => normalizeQuestRewards({ [MEDALLION]: 'not a real option' }), /INVALID_QUEST_REWARDS/)
  assert.throws(() => normalizeQuestRewards({ 'quest unknown': option(MEDALLION) }), /INVALID_QUEST_REWARDS/)

  const managed = { mode: 'legacy', confirmed: { [TAWHOAS]: option(TAWHOAS, 0), resistancePenalty: -60 } }
  assert.equal(hasQuestRewards(null), false)
  assert.equal(hasQuestRewards({ mode: 'asImported' }), false)
  assert.equal(hasQuestRewards({ mode: 'legacy', confirmed: { resistancePenalty: -60 } }), false)
  assert.equal(hasQuestRewards(managed), true)
  assert.equal(hasQuestRewards({ mode: 'legacy', confirmed: {}, rewardsManaged: true }), true)
  assert.equal(hasQuestRewards({ mode: 'quests', confirmed: {} }), true)
  assert.deepEqual(appliedQuestRewards(managed), { [TAWHOAS]: option(TAWHOAS, 0) })
  assert.deepEqual(appliedQuestRewards({ mode: 'legacy', confirmed: { resistancePenalty: -60 } }), {})
  const warnings = [WEGAME_WARNING, 'keep this warning']
  assert.deepEqual(filterQuestWarnings(warnings, managed), ['keep this warning'])
  assert.deepEqual(filterQuestWarnings(warnings, { mode: 'legacy', confirmed: {} }), warnings)
  assert.deepEqual(appliedQuestRewards({ mode: 'legacy', confirmed: {}, rewardsManaged: true }), {})
})

test('quests mode overrides existing choices, clears unselected choices with None and filters the WeGame warning', async () => {
  const initial = Object.fromEntries(QUEST_REWARDS.map(entry => [entry.key, entry.options[entry.options.length - 1]]))
  initial['questAct 1ClearfellBeira'] = true
  const chosen = { [MEDALLION]: option(MEDALLION, 0), [TAWHOAS]: option(TAWHOAS, 0), [PILLARS]: option(PILLARS, 6) }
  const { pob, values, edits } = fakePob(initial)
  const out = await characterRunner(pob)({ source: 'eJquests', correctionsMode: 'quests', questRewards: chosen })

  assert.equal(edits.length, 1)
  const changed = edits[0].spec.configVars
  assert.deepEqual(Object.keys(changed).sort(), QUEST_REWARD_KEYS.filter(key => key !== PILLARS).sort())
  assert.equal(changed[MEDALLION], chosen[MEDALLION])
  assert.equal(changed[TAWHOAS], chosen[TAWHOAS])
  assert.equal(changed[DRAUGHT], 'None')
  assert.equal(changed[GODDESS], 'None')
  assert.equal(Object.hasOwn(changed, PILLARS), false)
  assert.equal(Object.hasOwn(changed, 'questAct 1ClearfellBeira'), false)
  assert.equal(values['questAct 1ClearfellBeira'], true)
  assert.equal(values[DRAUGHT], 'None')
  assert.deepEqual(out.correctionLayer, { mode: 'quests', confirmed: chosen, alreadyPresent: [PILLARS], applied: [MEDALLION, TAWHOAS] })
  assert.deepEqual(out.warnings, ['keep this warning'])
  assert.equal(out.provenance.scenario, 'quest-rewards')
  assert.equal(out.code, 'exported-code')

  const cleared = fakePob({ [TAWHOAS]: option(TAWHOAS, 1), [GODDESS]: option(GODDESS, 1) })
  const empty = await characterRunner(cleared.pob)({ source: 'eJquests', correctionsMode: 'quests', questRewards: {} })
  assert.equal(cleared.edits.length, 1)
  assert.deepEqual(cleared.edits[0].spec.configVars, { [TAWHOAS]: 'None', [GODDESS]: 'None' })
  assert.deepEqual(empty.correctionLayer, { mode: 'quests', confirmed: {}, alreadyPresent: [], applied: [] })
  assert.deepEqual(empty.warnings, ['keep this warning'])
  assert.deepEqual(cleared.values, { [TAWHOAS]: 'None', [GODDESS]: 'None' })

  await assert.rejects(characterRunner(pob)({ source: 'eJquests', correctionsMode: 'quests' }), /QUEST_REWARDS_REQUIRED/)
  await assert.rejects(characterRunner(pob)({ source: 'eJquests', correctionsMode: 'quests', questRewards: { bad: 'x' } }), /INVALID_QUEST_REWARDS/)
})

test('legacy mode with saved quest choices replaces only reward keys and keeps other correction conflicts', async () => {
  const source = 'eJlegacyquestprofile'
  const profile = { 'questAct 1ClearfellBeira': true, resistancePenalty: -60, [TAWHOAS]: option(TAWHOAS, 1) }
  const rewards = { [TAWHOAS]: option(TAWHOAS, 0), [GODDESS]: option(GODDESS, 1) }
  const make = () => fakePob({ 'questAct 1ClearfellBeira': true, resistancePenalty: -60, [TAWHOAS]: option(TAWHOAS, 1) })
  const first = make()
  const run = characterRunner(first.pob, { corrections: profile, correctionSourceId: characterSourceId(source), requireCorrectionSource: true })

  await assert.rejects(run({ source: 'eJother', correctionsMode: 'legacy', questRewards: rewards }), /CORRECTION_PROFILE_SOURCE_MISMATCH/)
  assert.equal(first.edits.length, 0)

  const out = await run({ source, correctionsMode: 'legacy', questRewards: rewards })
  assert.equal(first.edits.length, 1)
  assert.deepEqual(first.edits[0].spec.configVars, { [TAWHOAS]: option(TAWHOAS, 0), [GODDESS]: option(GODDESS, 1) })
  assert.equal(first.values[TAWHOAS], option(TAWHOAS, 0))
  assert.equal(first.values[GODDESS], option(GODDESS, 1))
  assert.equal(first.values['questAct 1ClearfellBeira'], true)
  assert.equal(first.values.resistancePenalty, -60)
  assert.deepEqual(out.correctionLayer, {
    mode: 'legacy',
    confirmed: { 'questAct 1ClearfellBeira': true, resistancePenalty: -60, [TAWHOAS]: option(TAWHOAS, 0), [GODDESS]: option(GODDESS, 1) },
    alreadyPresent: ['questAct 1ClearfellBeira', 'resistancePenalty'],
    applied: [TAWHOAS, GODDESS],
    rewardsManaged: true,
  })
  assert.deepEqual(out.warnings, ['keep this warning'])
  assert.equal(out.provenance.scenario, 'legacy-corrected')

  const cleared = make()
  const clearedRun = characterRunner(cleared.pob, { corrections: profile, correctionSourceId: characterSourceId(source), requireCorrectionSource: true })
  const empty = await clearedRun({ source, correctionsMode: 'legacy', questRewards: {} })
  assert.deepEqual(cleared.edits[0].spec.configVars, { [TAWHOAS]: 'None' })
  assert.deepEqual(empty.correctionLayer, {
    mode: 'legacy',
    confirmed: { 'questAct 1ClearfellBeira': true, resistancePenalty: -60 },
    alreadyPresent: ['questAct 1ClearfellBeira', 'resistancePenalty'],
    applied: [],
    rewardsManaged: true,
  })
  assert.deepEqual(empty.warnings, ['keep this warning'])

  const conflicted = fakePob({ 'questAct 1ClearfellBeira': 'somewhere else' })
  const conflictRun = characterRunner(conflicted.pob, { corrections: profile, correctionSourceId: characterSourceId(source), requireCorrectionSource: true })
  await assert.rejects(conflictRun({ source, correctionsMode: 'legacy', questRewards: rewards }), /CORRECTION_PROFILE_CONFLICT/)
})

test('applying quest rewards merges the legacy correction layer, preserves roster metadata and saves the selection', async () => {
  let now = 100
  const state = memoryState()
  const runnerCalls = []
  const oldChoice = option(TAWHOAS, 1)
  const runner = async (input) => {
    runnerCalls.push({ ...input })
    if (input.correctionsMode === 'quests') {
      return {
        code: 'rewards-code',
        summary: { build: { level: 71, className: 'Monk', classNameZh: '武僧' } },
        correctionLayer: { mode: 'quests', confirmed: { ...input.questRewards }, alreadyPresent: [TAWHOAS], applied: [GODDESS] },
        warnings: [WEGAME_WARNING, 'other warning'],
        provenance: { realm: 'cn', engineBuild: 'fixture', scenario: 'quest-rewards' },
      }
    }
    return {
      code: 'base-code',
      summary: { build: { level: 70, className: 'Monk', classNameZh: '武僧' } },
      correctionLayer: {
        mode: 'legacy',
        confirmed: { 'questAct 1ClearfellBeira': true, resistancePenalty: -60, [TAWHOAS]: oldChoice },
        alreadyPresent: ['questAct 1ClearfellBeira', 'resistancePenalty'],
        applied: [TAWHOAS],
      },
      warnings: [WEGAME_WARNING, 'other warning'],
      provenance: { realm: 'cn', engineBuild: 'fixture', scenario: 'legacy-corrected' },
    }
  }
  const operations = createOperations({ state, clock: () => now, runners: { refresh: runner } })
  const imported = await operations.refreshCharacter({ source: 'source-a', name: '行者甲' })
  const firstId = imported.characters[0].id
  assert.deepEqual(imported.questRewards, { [TAWHOAS]: oldChoice })
  assert.deepEqual(imported.warnings, ['other warning'])
  assert.deepEqual(imported.corrections, { alreadyPresent: 2, applied: 1 })
  assert.equal(runnerCalls.length, 1)

  await operations.wait(operations.start('acknowledgeWarnings', { warnings: ['other warning'] }).id)
  const renamed = await operations.wait(operations.start('renameCharacter', { id: firstId, name: '我的角色' }).id)
  assert.equal(renamed.status, 'completed')
  const rosterBefore = (await state.read()).roster[0]

  now = 200
  const rewards = { [TAWHOAS]: option(TAWHOAS, 0), [GODDESS]: option(GODDESS, 1) }
  const job = await operations.wait(operations.start('applyQuestRewards', { choices: rewards }).id)
  assert.equal(job.status, 'completed')
  assert.deepEqual(runnerCalls.at(-1), { source: 'base-code', correctionsMode: 'quests', questRewards: rewards })
  assert.equal(job.result.provenance.scenario, 'legacy-corrected')
  assert.equal(job.result.provenance.importedAt, 200)
  assert.deepEqual(job.result.questRewards, rewards)
  assert.deepEqual(job.result.warnings, ['other warning'])
  assert.deepEqual(job.result.corrections, { alreadyPresent: 3, applied: 1 })
  assert.equal(job.result.characters[0].id, firstId)
  assert.equal(job.result.characters[0].name, '我的角色')
  assert.equal(job.result.characters[0].level, 71)
  assert.deepEqual(job.result.acknowledgedWarnings, ['other warning'])

  const saved = await state.read()
  assert.deepEqual(saved.questRewards, rewards)
  assert.equal(saved.baseline.code, 'rewards-code')
  assert.deepEqual(saved.baseline.correctionLayer, {
    mode: 'legacy',
    confirmed: { 'questAct 1ClearfellBeira': true, resistancePenalty: -60, [TAWHOAS]: rewards[TAWHOAS], [GODDESS]: rewards[GODDESS] },
    alreadyPresent: ['questAct 1ClearfellBeira', 'resistancePenalty', TAWHOAS],
    applied: [GODDESS],
    rewardsManaged: true,
  })
  assert.equal(saved.baseline.provenance.scenario, 'legacy-corrected')
  assert.equal(saved.roster.length, 1)
  assert.equal(saved.roster[0].id, rosterBefore.id)
  assert.equal(saved.roster[0].name, rosterBefore.name)
  assert.equal(saved.roster[0].sourceHash, rosterBefore.sourceHash)
  assert.deepEqual(saved.roster[0].acknowledgedWarnings, rosterBefore.acknowledgedWarnings)
  assert.deepEqual(saved.roster[0].baseline, saved.baseline)

  await operations.refreshCharacter({ source: 'source-a', correctionsMode: 'legacy' })
  assert.equal(runnerCalls.at(-1).correctionsMode, 'legacy')
  assert.deepEqual(runnerCalls.at(-1).questRewards, rewards)
  const explicit = { [MEDALLION]: option(MEDALLION, 0) }
  await operations.refreshCharacter({ source: 'source-a', correctionsMode: 'legacy', questRewards: explicit })
  assert.deepEqual(runnerCalls.at(-1).questRewards, explicit)
})

test('quest reward state validation and missing baseline errors are reported safely', async () => {
  const state = memoryState()
  await assert.rejects(state.update(prev => ({ ...prev, questRewards: { bad: 'x' } })), /Invalid companion state schema/)
  const operations = createOperations({ runners: { refresh: async () => { throw new Error('should not run') } } })
  const missing = await operations.wait(operations.start('applyQuestRewards', { choices: {} }).id)
  assert.equal(missing.status, 'failed')
  assert.equal(missing.error, 'NO_BASELINE')
  const invalid = await operations.wait(operations.start('applyQuestRewards', { choices: { bad: 'x' } }).id)
  assert.equal(invalid.status, 'failed')
  assert.equal(invalid.error, 'INVALID_QUEST_REWARDS')
})
