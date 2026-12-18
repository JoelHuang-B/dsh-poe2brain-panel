#!/usr/bin/env bash
set -euo pipefail

legacy=dsh-poe2brain-panel
destination=${1:?Pass an existing rollback artifacts directory}
archive="$destination/local-dsh-poe2brain-panel-0.1.0.tgz"
[[ -d "$destination" && ! -e "$archive" ]]
scratch=$(mktemp -d -t poe2-legacy-rollback.XXXXXXXX)
if [[ "$scratch" == [A-Za-z]:/* ]]; then scratch=$(cygpath -u "$scratch"); fi
[[ "$scratch" == /*/poe2-legacy-rollback.* ]]
trap 'rm -rf -- "$scratch"' EXIT

mkdir "$scratch/staged" "$scratch/restored"
entries=(client.js cordis.patch.yml docs/DETAIL.md docs/preview.svg icon.svg index.js locale/en.json locale/zh.json updater.js)
for file in "${entries[@]}"; do
  mkdir -p "$scratch/staged/$(dirname "$file")"
  cp -- "$legacy/$file" "$scratch/staged/$file"
done

# Fix the missing updater entry in the staged manifest only; do not archive role data.
node --input-type=module - "$legacy/package.json" "$scratch/staged/package.json" <<'NODE'
import { readFileSync, writeFileSync } from 'node:fs'
import assert from 'node:assert/strict'
const old = JSON.parse(readFileSync(process.argv[2],'utf8'))
assert.equal(old.name,'@local/dsh-poe2brain-panel')
assert.equal(old.version,'0.1.0')
assert.ok(!old.files.includes('updater.js'))
writeFileSync(process.argv[3], JSON.stringify({...old,files:[...old.files,'updater.js']},null,2)+'\n', {flag:'wx'})
NODE
npm pack --ignore-scripts --silent --offline "$scratch/staged" --pack-destination "$scratch"
packed="$scratch/$(basename "$archive")"
diff -u <(printf 'package/%s\n' "${entries[@]}" package.json | sort) <(tar -tzf "$packed" | tr -d '\r' | sort)
tar -xzf "$packed" -C "$scratch/restored"
for file in "${entries[@]}"; do cmp -s "$scratch/restored/package/$file" "$legacy/$file"; done
node --check "$scratch/restored/package/client.js"
node --check "$scratch/restored/package/index.js"
node --check "$scratch/restored/package/updater.js"

node --input-type=module - "$scratch/restored/package" <<'NODE'
import { readFile } from 'node:fs/promises'
import { join } from 'node:path'
import { pathToFileURL } from 'node:url'
import { runInNewContext } from 'node:vm'
import assert from 'node:assert/strict'
const root = process.argv[2]
const { apply } = await import(pathToFileURL(join(root,'index.js')))
const routes = new Set()
let unload
await apply({ webServer:{ register(spec){ assert.equal(spec.kind,'exact');routes.add(spec.path);return () => routes.delete(spec.path) } }, effect(fn){unload=fn()} })
assert.deepEqual([...routes], ['info','run','refresh','audit-card','workbench','update/check','update/apply','update/status'].map(x=>'/poe2brain/v1/'+x))
unload()
assert.equal(routes.size,0)
let entry
runInNewContext(await readFile(join(root,'client.js'),'utf8'),{window:{__ModuleLoader__:{load(value){entry=value}}}})
assert.equal(entry.id,'@local/dsh-poe2brain-panel')
assert.equal(typeof entry.factory,'function')
console.log('PASS: legacy archive members, old byte-identical code, eight Host routes/disposal, Client loader; no role files')
NODE

# Copy after the restore probe has passed; never overwrite an earlier rollback artifact.
node --input-type=module - "$packed" "$archive" <<'NODE'
import { copyFileSync, constants } from 'node:fs'
copyFileSync(process.argv[2],process.argv[3],constants.COPYFILE_EXCL)
NODE
sha256sum "$archive"
