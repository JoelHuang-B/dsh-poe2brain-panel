import assert from 'node:assert/strict'
import test from 'node:test'
import { createActions } from '../actions.js'
import { createOperations } from '../operations.js'

test('craft readback keeps the last reported spend and stops even when the item did not change', async () => {
  const calls = []
  const pob = {
    inspect: async item => ({ baseType: 'Stellar Amulet', ilvl: 82, rarity: 'Magic', prefixes: [{ rawText: item }] }),
    run: async args => {
      calls.push(args.slice(0, 2))
      return { baseType: 'Stellar Amulet', ilvl: 82, feasible: true, recommendedProfile: 'balanced',
        routes: [{ profileId: 'balanced', expectedCostEx: 30, policySteps: [{ action: 'Greater Regal Orb', hitProbability: 0.01 }] }] }
    },
  }
  const ops = createOperations({ actions: createActions({ pob }) })
  const action = async (name, input) => {
    const ended = await ops.wait(ops.start(name, input).id)
    assert.equal(ended.status, 'completed', ended.error)
    return ended.result
  }
  try {
    const start = await action('planCraft', { mode: 'guided', item: '+24 to maximum Mana', wants: 'increased maximum Life', budget: '1D' })
    const repeat = await action('continueCraft', { planId: start.data.id, item: '+24 to maximum Mana', spent: '0.5D' })
    assert.equal(repeat.data.decision, 'unchanged')
    assert.equal(repeat.data.remaining, 0.5)
    assert.ok(repeat.warnings.includes('CRAFT_ITEM_UNCHANGED'))
    const changed = await action('continueCraft', { planId: repeat.data.id, item: '+30 to maximum Mana' })
    assert.equal(changed.data.spent.amount, 0.5)
    assert.equal(changed.data.remaining, 0.5)
    const stop = await action('continueCraft', { planId: changed.data.id, item: '+30 to maximum Mana', spent: '1D' })
    assert.equal(stop.data.decision, 'stopBudget')
    assert.equal(stop.data.remaining, 0)
    assert.ok(stop.warnings.includes('CRAFT_ITEM_UNCHANGED'))
    assert.equal(stop.data.routes[0].routeSuccessChance, null)
    assert.equal(stop.data.routes[0].expectedCost, null)
    assert.equal(calls.length, 2, 'unchanged state should never rerun the solver or make a market request')
  } finally { await ops.close() }
})
