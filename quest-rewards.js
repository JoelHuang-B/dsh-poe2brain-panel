// Campaign choice quest rewards that PoB2 exposes as configuration overrides.
// Keys and option strings mirror engine/PoE2/Data/QuestRewards.lua (pathOfBuilding-PoE2).
export const QUEST_REWARDS = Object.freeze([
  Object.freeze({
    key: 'questAct 2Valley of the TitansMedallion',
    options: Object.freeze([
      '30% increased Charm Charges Gained\n\t+1 Charm Slot',
      '30% increased Charm Effect Duration\n\t+1 Charm Slot',
    ]),
  }),
  Object.freeze({
    key: 'questAct 3Venom CryptsVenom Draught',
    options: Object.freeze([
      '25% increased Stun Threshold',
      '30% increased Elemental Ailment Threshold',
      '25% increased Mana Regeneration Rate',
    ]),
  }),
  Object.freeze({
    key: 'questAct 4Eye of HinekoraTribal Medicine',
    options: Object.freeze([
      '30% increased Global Armour, Evasion and Energy Shield',
      '+15% of Armour also applies to Elemental Damage\n\tGain Deflection Rating equal to 12% of Evasion Rating\n\t12% faster start of Energy Shield Recharge',
    ]),
  }),
  Object.freeze({
    key: "questAct 4Halls Of The DeadTawhoa's Test",
    options: Object.freeze(['+5 to Dexterity', '+5% to Lightning Resistance']),
  }),
  Object.freeze({
    key: "questAct 4Halls Of The DeadTasalio's Test",
    options: Object.freeze(['+5 to Intelligence', '+5% to Cold Resistance']),
  }),
  Object.freeze({
    key: "questAct 4Halls Of The DeadNgamahu's Test",
    options: Object.freeze(['+5 to Strength', '+5% to Fire Resistance']),
  }),
  Object.freeze({
    key: 'questAct 4Abandoned PrisonGoddess of Justice',
    options: Object.freeze(['30% increased Life Recovery from Flasks', '30% increased Mana Recovery from Flasks']),
  }),
  // Removed from the 1.0 campaign; retained so older saved choices normalize and are cleared with None.
  Object.freeze({
    key: 'questInterlude 2QimahSeven Pillars',
    options: Object.freeze([
      '+5% to all Elemental Resistances',
      '3% increased Movement Speed',
      '15% increased Global Armour, Evasion and Energy Shield',
      '20% increased Presence Area Of Effect',
      '12% increased Cooldown Recovery Rate',
      '+5 to all Attributes',
      '5% increased Experience Gain\n\t-5% to all Elemental Resistances\n\t3% reduced Movement Speed\n\t15% reduced Global Armour, Evasion and Energy Shield\n\t20% reduced Presence Area Of Effect\n\t12% reduced Cooldown Recovery Rate\n\t5% reduced Attributes',
    ]),
  }),
])

const REWARD_OPTIONS = new Map(QUEST_REWARDS.map(entry => [entry.key, new Set(entry.options)]))
const REWARD_KEYS = new Set(QUEST_REWARDS.map(entry => entry.key))
export const QUEST_REWARD_KEYS = Object.freeze(QUEST_REWARDS.map(entry => entry.key))

export function normalizeQuestRewards(value, { allowEmpty = false } = {}) {
  if (value === null || value === undefined) {
    if (allowEmpty) return {}
    throw new Error('QUEST_REWARDS_REQUIRED')
  }
  if (typeof value !== 'object' || Array.isArray(value)) throw new Error('INVALID_QUEST_REWARDS')
  const out = {}
  for (const [key, raw] of Object.entries(value)) {
    if (raw === '' || raw === null || raw === undefined) continue
    const options = REWARD_OPTIONS.get(key)
    if (!options || typeof raw !== 'string' || !options.has(raw)) throw new Error('INVALID_QUEST_REWARDS')
    out[key] = raw
  }
  if (!allowEmpty && Object.keys(out).length === 0) throw new Error('QUEST_REWARDS_REQUIRED')
  return out
}

export function hasQuestRewards(layer) {
  if (!layer || (layer.mode !== 'legacy' && layer.mode !== 'quests')) return false
  if (layer.mode === 'quests' || layer.rewardsManaged === true) return true
  if (!layer.confirmed || typeof layer.confirmed !== 'object') return false
  return Object.keys(layer.confirmed).some(key => REWARD_KEYS.has(key))
}

export function appliedQuestRewards(layer) {
  if (!hasQuestRewards(layer)) return {}
  const out = {}
  for (const entry of QUEST_REWARDS) {
    if (typeof layer.confirmed[entry.key] === 'string') out[entry.key] = layer.confirmed[entry.key]
  }
  return out
}

export function filterQuestWarnings(warnings, layer) {
  if (!Array.isArray(warnings) || !hasQuestRewards(layer)) return warnings
  return warnings.filter(item => typeof item !== 'string' || !item.startsWith('WeGame GetTalentTree returned null skill_overrides'))
}
