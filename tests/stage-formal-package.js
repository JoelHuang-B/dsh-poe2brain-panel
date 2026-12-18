import assert from 'node:assert/strict'
import { copyFile, mkdir, readFile, writeFile } from 'node:fs/promises'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const root = fileURLToPath(new URL('..',import.meta.url))
const target = resolve(process.argv[2]||'')
const safe=resolve(root,'..','.tmp')
assert.ok(process.argv[2] && dirname(target)===safe && /^poe2-panel-release-[\da-z.-]+$/i.test(target.slice(safe.length+1)),'Use an absent .tmp/poe2-panel-release-<label> directory')
const version=process.argv[3]
assert.match(version||'',/^\d+\.\d+\.\d+(?:-rc\.\d+)?$/)
await mkdir(target,{mode:0o700})
const files=['actions.js','budget.js','client.js','cordis.patch.yml','docs/DETAIL.md','drafts.js','icon.svg','index.js','locale/en.json','locale/zh.json','model.js','operations.js','package.json','runtime.js','updater.js']
const source=(name)=>readFile(join(root,name),'utf8')
const put=(name,body)=>writeFile(join(target,name),body,{flag:'wx',encoding:'utf8'})
const id='@local/dsh-poe2brain-panel'
function only(text,from,to) {
  assert.equal(text.split(from).length,2,`Expected a single identity marker: ${from}`)
  return text.replace(from,to)
}
for(const dir of ['docs','locale']) await mkdir(join(target,dir))
const fromManifest=JSON.parse(await source('package.json'))
assert.equal(fromManifest.name,'@local/dsh-poe2-companion-candidate')
await put('package.json',JSON.stringify({...fromManifest,name:id,version,description:'PoE2 面板 · 角色、构筑与国服装备'},null,2)+'\n')
await put('cordis.patch.yml',`- insert:\n    - id: poe2brain-panel\n      name: '${id}'\n      config: {}\n`)
let client=await source('client.js')
for(const [from,to] of [
  ['@local/dsh-poe2-companion-candidate',id],
  ["const NS = 'poe2Companion', TAB = 'poe2-companion/candidate', API = '/poe2-companion/v1'","const NS = 'poe2Panel', TAB = 'poe2brain/panel', API = '/poe2-panel/v1'"],
  ["kind:'poe2-companion'","kind:'poe2brain'"],
  ["id:'poe2-companion',order:62","id:'poe2brain-panel',order:62"],
  ["title:['PoE2 局外助手','PoE2 Companion']","title:['PoE2 面板','PoE2 Panel']"],
  ["'隔离候选：角色、国服市集、构筑与做装','Isolated candidate: character, CN market, builds and crafting'","'角色、国服市集、构筑试算和做装','Character, CN market, builds and crafting'"],
]) client=only(client,from,to)
await put('client.js',client)
let host=await source('index.js')
for(const [from,to] of [["'/poe2-companion/v1'","'/poe2-panel/v1'"],["'dsh-poe2-companion-candidate'","'dsh-poe2-panel'"],["'poe2_companion_read'","'poe2_panel_read'"],[`const PANEL_VERSION = '${fromManifest.version}'`,`const PANEL_VERSION = '${version}'`]]) host=only(host,from,to)
await put('index.js',host)
for(const lang of ['zh','en']) {
  const file=`locale/${lang}.json`, data=JSON.parse(await source(file))
  data.meta.title=lang==='zh'?'PoE2 面板':'PoE2 Panel'
  await put(file,JSON.stringify(data,null,2)+'\n')
}
let documentation=await source('docs/DETAIL.md')
for(const [from,to] of [
  ['## 候选运行边界（供批准后试装时使用）','## 正式包运行与备份边界'],
  ['%LOCALAPPDATA%/dsh-poe2-companion-candidate/state-v1.json','%LOCALAPPDATA%/dsh-poe2-panel/state-v1.json'],
  ['poe2brain 缓存也在候选目录','poe2brain 缓存在同一正式状态根下的 `brain` 子目录'],
  ['不要让多个 Host 同时写候选状态','不要让多个 Host 同时写同一个正式状态根'],
  ['关闭候选时只停它自己的计算进程','关闭本插件时只停它自己的计算进程'],
  ['获准后单独试装候选，不动旧插件。','获准后仅在隔离 DSH 环境演练安装与回退，不动现用旧插件。'],
  ['原面板不能被候选替代前先妥善保留','正式验收通过之前妥善保留原面板'],
  ['则停用候选，回到原标签／原包，保留候选数据供诊断','则停止切换并恢复原包，保留新版状态供诊断'],
]) documentation=only(documentation,from,to)
await put('docs/DETAIL.md',`# PoE2 面板 · ${version}\n\n此包复用原入口，无预置角色、凭据或校正。部署时按正式替换计划设置本机 CLI 与迁移路径；候选版只用于隔离试验。\n\n${documentation}`)
const rewritten=new Set(['client.js','index.js','package.json','cordis.patch.yml','docs/DETAIL.md','locale/zh.json','locale/en.json'])
for(const name of files) if(!rewritten.has(name)) await copyFile(join(root,name),join(target,name))
console.log(`Staged ${id}@${version}: ${files.length} allowlisted files; no live profile or config touched`)
