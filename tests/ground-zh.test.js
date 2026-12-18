import test from 'node:test'
import assert from 'node:assert/strict'
import { readFile } from 'node:fs/promises'
import { existsSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import { GROUND_TITLES_ZH, localizeGround, toZhCn } from '../ground-zh.js'

test('reference names fold traditional Chinese to simplified', () => {
  assert.equal(toZhCn('冰凍'), '冰冻')
  assert.equal(toZhCn('冰凍門檻'), '冰冻门槛')
  assert.equal(toZhCn('可冰凍'), '可冰冻')
  assert.equal(toZhCn('Freeze 冰凍（已驗證）'), 'Freeze 冰冻（已验证）')
  assert.equal(toZhCn(''), '')
  assert.equal(toZhCn(null), null)
  assert.equal(toZhCn(7), 7)
})

test('every mechanics card has a Simplified Chinese title', async () => {
  const entries = Object.entries(GROUND_TITLES_ZH)
  assert.ok(entries.length >= 65)
  for (const [slug, title] of entries) {
    assert.match(slug, /^[a-z0-9_]+$/)
    assert.ok(title.trim().length > 2, slug)
    assert.match(title, /[\u4e00-\u9fff]/, slug)
  }
  const factsUrl = new URL('../../pob4agents/app/assets/ssot/data/mechanics_facts.json', import.meta.url)
  if (!existsSync(fileURLToPath(factsUrl))) return
  const facts = JSON.parse(await readFile(factsUrl, 'utf8'))
  const list = Array.isArray(facts) ? facts : Object.values(facts)
  const slugs = list.map(card => card?.slug).filter(Boolean)
  assert.ok(slugs.length >= 65)
  assert.deepEqual(slugs.filter(slug => !GROUND_TITLES_ZH[slug]), [])
})

test('localizeGround adds display fields without mutating the engine payload', () => {
  const data = {
    cards: [
      { slug: 'shock_chill_freeze_electrocute_thresholds', title: 'Shock (20% Base), Chill (30-50%), Freeze & Electrocute Buildup Thresholds' },
      { slug: 'unknown_card', title: 'Unknown', titleZh: '未知冰凍' },
      { slug: 'plain', title: 'Plain' },
    ],
    referenceEntries: [
      { name: 'Freeze', nameZh: '冰凍' },
      { name: 'Freeze Threshold', nameZh: '冰凍門檻' },
    ],
    cookbookEntries: [{ title_zh: '冰凍入門' }],
  }
  const out = localizeGround(data)
  assert.equal(out.cards[0].titleZh, GROUND_TITLES_ZH.shock_chill_freeze_electrocute_thresholds)
  assert.equal(out.cards[1].titleZh, '未知冰冻')
  assert.equal(out.cards[2].titleZh, undefined)
  assert.deepEqual(out.referenceEntries.map(entry => entry.nameZhCn), ['冰冻', '冰冻门槛'])
  assert.equal(out.cookbookEntries[0].titleZh, '冰冻入门')
  assert.equal(out.cards[0].title, 'Shock (20% Base), Chill (30-50%), Freeze & Electrocute Buildup Thresholds')
  assert.equal(data.cards[0].titleZh, undefined)
  assert.equal(data.referenceEntries[0].nameZhCn, undefined)
  assert.equal(localizeGround(null), null)
  assert.deepEqual(localizeGround([1, 2]), [1, 2])
})
