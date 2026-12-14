#!/usr/bin/env bash
# Run the action over the corpus in corpus/repos.txt and keep the raw JSON.
#
#   ./corpus/run.sh [workdir]      # default workdir: /tmp/arabic-text-check-corpus
#
# Clones shallowly, checks out the recorded commit when it is reachable, and
# runs the action from inside each repository so the paths in the findings are
# the paths a maintainer sees.
set -euo pipefail

HERE="$(cd "$(dirname "$0")" && pwd)"
ROOT="$(dirname "$HERE")"
WORK="${1:-/tmp/arabic-text-check-corpus}"
OUT="$HERE/out"
mkdir -p "$WORK" "$OUT"

while read -r repo commit note; do
  case "$repo" in ""|\#*) continue ;; esac
  name="$(basename "$repo")"
  dir="$WORK/$name"
  if [ ! -d "$dir/.git" ]; then
    echo "cloning $repo"
    git clone --depth 1 -q "https://github.com/$repo.git" "$dir"
  fi
  ( cd "$dir" && git fetch -q --depth 1 origin "$commit" 2>/dev/null && git checkout -q "$commit" 2>/dev/null || true )
  echo "scanning $name"
  ( cd "$dir" && node "$ROOT/src/main.js" --path . --json --max-findings 10000 ) > "$OUT/$name.json"
done < "$HERE/repos.txt"

python3 "$HERE/report.py"
