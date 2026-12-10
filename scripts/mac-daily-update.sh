#!/bin/bash
# 喺少爺部 Mac 每日由 launchd 執行：讀會展活動 → 有變先 commit + push。
# 會展會擋雲端伺服器（GitHub Actions 403），所以改喺家用網絡行。
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
GIT=(git -c credential.helper= -c 'credential.helper=!gh auth git-credential')
echo "== $(date '+%F %T') start"
fail() { echo "FAILED: $1"; osascript -e "display notification \"$1\" with title \"柴柴：會展活動更新失敗\"" >/dev/null 2>&1; exit 1; }
"${GIT[@]}" pull --rebase -q origin main || fail "git pull 失敗"
node --test >/dev/null 2>&1 || fail "測試唔過"
node scripts/fetch-hkcec.mjs || fail "讀唔到會展網站（可能改版或者斷網）"
if "${GIT[@]}" diff --quiet -- hkcec.json; then echo "no change"; exit 0; fi
"${GIT[@]}" add hkcec.json && "${GIT[@]}" commit -q -m "Update HKCEC events (Mac daily)" && "${GIT[@]}" push -q origin main || fail "git push 失敗"
echo "pushed"
