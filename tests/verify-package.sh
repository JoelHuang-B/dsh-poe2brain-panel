#!/usr/bin/env bash
set -euo pipefail

archive=${1:?Pass the locally built candidate tarball}
source_root=${2:-poe2-companion-candidate}
flavor=${3:-candidate}
[[ "$flavor" == formal || "$flavor" == candidate ]]
scratch=$(mktemp -d -t poe2-companion-package.XXXXXXXX)
if [[ "$scratch" == [A-Za-z]:/* ]]; then scratch=$(cygpath -u "$scratch"); fi
[[ "$scratch" == /*/poe2-companion-package.* ]]
trap 'rm -rf -- "$scratch"' EXIT

expected=$(printf 'package/%s\n' actions.js budget.js client.js cordis.patch.yml docs/DETAIL.md drafts.js icon.svg index.js locale/en.json locale/zh.json model.js operations.js package.json runtime.js updater.js | sort)
actual=$(tar -tzf "$archive" | tr -d '\r' | sort)
diff -u <(printf '%s\n' "$expected") <(printf '%s\n' "$actual")
tar -xzf "$archive" -C "$scratch"

while IFS= read -r entry; do
  relative=${entry#package/}
  if [[ "$relative" == *.js ]]; then node --check "$scratch/$entry"; fi
  cmp -- "$scratch/$entry" "$source_root/$relative"
done <<< "$expected"

node poe2-companion-candidate/tests/verify-packaged-contract.js "$scratch/package" "$flavor"
