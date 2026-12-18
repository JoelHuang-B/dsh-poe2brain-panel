import assert from 'node:assert/strict'
import { test } from 'node:test'
import { mkdtemp, readFile, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { createServer } from 'node:net'
import { buildSource, characterRunner, createPobRunner } from '../runtime.js'

test('only supported build texts and public source kinds reach the CLI', () => {
  assert.throws(() => buildSource('@C:/personal/profile'), /本机路径/)
  assert.throws(() => buildSource('https://poe.ninja@localhost/private'), /来源/)
  assert.throws(() => buildSource('https://poe.ninja:8080/build'), /来源/)
  assert.deepEqual(buildSource('https://poe.ninja/poe2/builds/test'), { url: 'https://poe.ninja/poe2/builds/test' })
  assert.deepEqual(buildSource('eNABCDEFGHIJKLMNOPQRSTUVWXYZ'), { text: 'eNABCDEFGHIJKLMNOPQRSTUVWXYZ' })
  assert.deepEqual(buildSource('eJABCDEF=='), { text: 'eJABCDEF==' })
})

test('real PoB2 roundtrip in owned scratch daemon', { skip: !process.env.POE2_COMPANION_CLI_PROBE, timeout: 145000 }, async (t) => {
  const portSocket = createServer()
  await new Promise((resolve, reject) => { portSocket.once('error', reject); portSocket.listen(0, '127.0.0.1', resolve) })
  const port = portSocket.address().port
  await new Promise((resolve) => portSocket.close(resolve))
  const root = await mkdtemp(join(tmpdir(), 'poe2-candidate-probe-'))
  const liveRuntime = resolve(process.env.LOCALAPPDATA, 'pob4agents2')
  const probe = createPobRunner({ binary: resolve('pob4agents/app/pob2.exe'), runtimeDir: root, engineDir: join(liveRuntime, 'engine'), port })
  await probe.validateIsolation(liveRuntime)
  try {
    const code = await readFile('poe2brain/tests/fixtures/iceshot_code.txt', 'utf8')
    const baseline = await characterRunner(probe, { corrections: { resistancePenalty: -60 } })({ source: code, correctionsMode: 'legacy' })
    assert.ok(baseline.code.length > 500)
    t.diagnostic(`public fixture export form: prefix ${baseline.code.slice(0,3)}; basic code ${/^[A-Za-z0-9_+/-]+={0,2}$/.test(baseline.code.trim())}`)
    assert.ok(buildSource(baseline.code).text)
    t.diagnostic(`summary keys: ${Object.keys(baseline.summary).join(', ')}`)
    t.diagnostic(`stamp keys: ${Object.keys(baseline.summary.versionStamp || {}).join(', ')}`)
    const config = await probe.run(['config', '--full', '--target', 'compare'])
    t.diagnostic(`config shape: ${JSON.stringify(Object.fromEntries(Object.entries(config).map(([k,v]) => [k, typeof v === 'object' && v ? Object.keys(v).slice(0, 12) : typeof v])))}`)
    for (const spec of [{ configVars: { resistancePenalty: -30 } }, { config: { level: 82 } }]) {
      try { t.diagnostic(`spec ${Object.keys(spec)[0]}: ${Object.keys(await probe.spec(spec, 'compare')).join(', ')}`) }
      catch (error) { t.diagnostic(error.message) }
    }
    const diagnostic = await probe.run(['diagnose', '--target', 'compare'])
    const spirit = await probe.run(['spirit', '--target', 'compare'])
    t.diagnostic(`spirit audit ${JSON.stringify(diagnostic.audit?.spirit).slice(0,1600)}; summary ${JSON.stringify(baseline.summary.card.values.spirit)}`)
    assert.equal(spirit.ok, true)
    const tdata = await probe.run(['tree', 'inspect', '--target', 'compare'])
    t.diagnostic(`tree inspect ${JSON.stringify(Object.fromEntries(Object.entries(tdata).map(([k,v])=>[k,Array.isArray(v)?[v.length,v[0]]:typeof v==='object'&&v?Object.keys(v).slice(0,8):v]))).slice(0,2000)}`)
    t.diagnostic(`diagnose shape: ${Object.keys(diagnostic).join(', ')}; gate active: ${Boolean(diagnostic.redTextGate?.required)}`)
    t.diagnostic(`gate keys: ${Object.keys(diagnostic.redTextGate || {}).join(', ')}; findings: ${JSON.stringify(diagnostic.findings?.map?.(v => [v.code, v.id, v.key, v.kind]))}`)
    t.diagnostic(`audit keys: ${Object.keys(diagnostic.audit || {}).join(', ')}`)
    const skills = await probe.run(['skills', '--target', 'compare'])
    const items = await probe.run(['items', '--full', '--include-raw', '--target', 'compare'])
    const equipped = items.items?.filter(item => items.slots?.some(slot => slot.selItemId === item.id)) || []
    t.diagnostic(`item req samples: ${JSON.stringify(equipped.slice(0,3).map(row=>[Object.keys(row),String(row.raw || row.rawText || '').split(/\r?\n/).filter(v => /requirement|required|level|str|dex|int/i.test(v)).slice(0,8)]))}`)
    t.diagnostic(`skill req keys: ${JSON.stringify(Object.fromEntries(Object.entries((await probe.run(['skills', '--full', '--target', 'compare'])).groups?.find(g=>g.gems?.length)?.gems[0] || {}).filter(([key])=>/req/i.test(key))))}`)
    for (const enemyIsBoss of ['None', false]) {
      try {
        await probe.spec({ configVars: { enemyIsBoss, resistancePenalty: -60 } }, 'compare')
        const out = await probe.run(['config', '--full', '--target', 'compare'])
        t.diagnostic(`map scenario ${JSON.stringify(enemyIsBoss)} readback ${JSON.stringify([out.inputs?.enemyIsBoss, out.vars?.enemyIsBoss])}`)
      } catch (e) { t.diagnostic(`map scenario ${JSON.stringify(enemyIsBoss)} ${e.code || e.message}`) }
    }
    const itemProbe = 'Item Class: Amulets\nRarity: Normal\nStellar Amulet\n--------\nRequires Level 60\n--------\nItem Level: 82\n--------\n+15 to Spirit (implicit)'
    try {
      const inspected = await probe.inspect(itemProbe)
      t.diagnostic(`inspect keys ${JSON.stringify(Object.keys(inspected))}; base ${JSON.stringify([inspected.baseType,inspected.item?.baseType,inspected.item?.baseName])}`)
      const { withInputFile } = await import('../operations.js')
      const equipped = await withInputFile(itemProbe, file => probe.run(['what-if', 'equip', '--slot', 'Amulet', '--item-file', file, '--apply', '--target', 'compare']))
      t.diagnostic(`equip verified ${JSON.stringify([equipped.applied, equipped.verified, Object.keys(equipped)])}`)
    } catch (e) { t.diagnostic(`inspect/equip ${e.code || e.message}`) }
    t.diagnostic(`item shape: ${JSON.stringify(Object.fromEntries(Object.entries(items).map(([k,v]) => [k, Array.isArray(v) ? Object.keys(v.find(item => item && typeof item === 'object') || {}) : typeof v === 'object' && v ? Object.keys(v).slice(0,20) : typeof v])))}`)
    t.diagnostic(`gem shape: ${JSON.stringify(Object.keys(skills.groups?.find(group => group.gems?.length)?.gems[0] || {}))}; core requirement keys: ${Object.keys(baseline.summary.coreStats || {}).filter(k => /req|^(str|dex|int)/i.test(k)).join(', ')}`)
    t.diagnostic(`skills shape: ${JSON.stringify(Object.fromEntries(Object.entries(skills).map(([k,v]) => [k, Array.isArray(v) ? Object.keys(v[0] || {}) : typeof v === 'object' && v ? Object.keys(v) : v])))}`)
    t.diagnostic(`selected config: ${JSON.stringify(Object.fromEntries(Object.entries(config.vars || {}).filter(([k]) => /enemy(level|isBoss)|resistancePenalty/i.test(k))))}`)
    const market = await probe.run(['trade', 'search', '--realm', 'cn', '--type', 'Stellar Amulet', '--fetch', '1'])
    t.diagnostic(`without forwarded cookie: ${market.realm} ${market.tier} ${market.authTier} ${market.listings?.length}; link ${market.searchUrl ? 'yes' : 'no'}; lock ${market.queryPayload?.query?.status?.option}`)
    t.diagnostic(`summary shape: ${JSON.stringify(Object.fromEntries(['build','coreStats','spirit','defence','weaponSetState'].map(k => [k, baseline.summary[k] && Object.keys(baseline.summary[k]).slice(0,30)])))}`)
    const { createActions } = await import('../actions.js')
    const { createOperations } = await import('../operations.js')
    const debugPob = { ...probe, ...Object.fromEntries(['run','load','export','summary','spec','inspect'].map(k=>[k,async (...args)=>{
      try { return await probe[k](...args) }
      catch(e) { t.diagnostic(`${k} ${k==='run'?args[0].slice(0,2).join(' '):''} ${e.code||e.message}`);throw e }
    }])) }
    const ops = createOperations({ runners:{ refresh:characterRunner(probe,{league:'Conquerors of Wraeclast'}) }, actions:createActions({pob:debugPob}) })
    const status = await ops.refreshCharacter({ source:code })
    const baselineId=status.provenance.baselineId
    const call = async (action, args = {}) => ops.wait(ops.start(action,{baselineId,...args}).id)
    const gaps=await probe.run(['fix-gaps','--target','compare'])
    t.diagnostic(`gaps keys and attribute shape: ${JSON.stringify(Object.fromEntries(Object.entries(gaps).filter(([k])=>!['candidates','suggestions','proposals'].includes(k)).map(([k,v])=>[k,/attr|deficit|gap|require/i.test(k)?JSON.stringify(v).slice(0,1100):typeof v==='object'&&v?Object.keys(v).slice(0,12):v])))}`)
    const ranked = await call('rankDraft',{kind:'rank-wheels',points:5})
    t.diagnostic(`wheel fields ${JSON.stringify([ranked.status,ranked.error,Object.keys(ranked.result?.data?.wheels?.[0] || {})])}`)
    const wheel = ranked.result?.data?.wheels?.[0]
    assert.ok(wheel?.notableIds?.length,'public fixture must return a passive wheel')
    const path = await call('rankDraft',{kind:'steiner',nodes:wheel.notableIds})
    assert.equal(path.status,'completed',path.error)
    assert.deepEqual(path.result.data.connectedTargets,wheel.notableIds)
    const named=await call('rankDraft',{kind:'steiner',nodes:[wheel.notableNamesZh[0],...wheel.notableIds.slice(1)]})
    assert.equal(named.status,'completed',named.error)
    assert.equal(named.result.status,'ok',JSON.stringify(named.result.data.unresolvedNodes))
    assert.deepEqual(named.result.data.connectedTargets,wheel.notableIds)
    const reserve = await call('spirit')
    assert.equal(reserve.result?.data.reservation?.unreserved,baseline.summary.card.values.spirit)
    const learn = await call('lookup',{kind:'gem',query:'Ice Shot'})
    const found = await call('findGear',{kind:'type',query:'Stellar Amulet',equipmentSlot:'Amulet',budget:'10D'})
    const craft = await call('planCraft',{mode:'endgame',base:'Stellar Amulet',ilvl:82,wants:'increased maximum Life',budget:'10D'})
    const nextCraft = await call('planCraft',{mode:'guided',item:itemProbe,wants:'increased maximum Life'})
    t.diagnostic(`guided craft ${JSON.stringify([nextCraft.status,nextCraft.error,Object.keys(nextCraft.result?.data || {}),nextCraft.result?.data?.routes?.[0]?.steps?.[0]]).slice(0,1800)}`)
    const rankedSupports = await call('rankSupports',{group:8})
    const rankedRunes = await call('rankRunes',{equipmentSlot:'Amulet',metric:'Spirit'})
    t.diagnostic(`rune and support ${JSON.stringify([rankedRunes.status,rankedRunes.error,rankedSupports.status,rankedSupports.error])}`)
    const drafted = await call('createDraft',{name:'QA'})
    const draftId=drafted.result?.data?.id
    assert.ok(draftId)
    const edited=await call('editDraft',{draftId,revision:1,change:{kind:'gem',group:8,gem:1,quality:1}})
    const treeEdit=await call('editDraft',{draftId,revision:2,change:{kind:'tree',node:path.result.data.addedNodeIds[0]}})
    assert.equal(treeEdit.status,'completed',treeEdit.error)
    const ab=await call('compareBuilds',{draftId,revision:3,scenario:'map'})
    assert.equal(ab.status,'completed',ab.error)
    assert.equal(ab.result.data.transitionCosts?.addedNodes,1)
    assert.equal(ab.result.data.comparable,false,'the public fixture still has a negative Spirit balance')
    const compare=await call('compareGear',{equipmentSlot:'Amulet',item:itemProbe})
    const tested={learn,found,craft,edit:edited,compare}
    t.diagnostic(`action checks ${JSON.stringify(Object.fromEntries(Object.entries(tested).map(([k,v])=>[k,[v.status,v.error,v.result?.warnings]])))}; compare reasons ${JSON.stringify(compare.result?.data?.[0]?.comparison?.reasons)}`)
    assert.equal(learn.status,'completed'); assert.equal(found.status,'completed'); assert.equal(craft.status,'completed'); assert.equal(edited.status,'completed'); assert.equal(compare.status,'completed')
    assert.equal(nextCraft.status,'completed',nextCraft.error)
    assert.equal(rankedSupports.status,'completed',rankedSupports.error)
    assert.equal(rankedRunes.status,'completed',rankedRunes.error)
    assert.equal(rankedRunes.result.provenance.metric,'Spirit')
  } finally {
    await probe.run(['stop'], { timeoutMs: 5000 }).catch(() => {})
    await rm(root, { recursive: true, force: true })
  }
})
