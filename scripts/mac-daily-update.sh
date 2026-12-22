#!/bin/bash
# 喺少爺部 Mac 每日由 launchd 執行：讀會展、啟德、亞博、西沙、城市售票網活動 → 有變先 commit + push。
# 會展會擋雲端伺服器（GitHub Actions 403），所以改喺家用網絡行。
# 一個場館讀唔到唔會阻住其他場館更新；有失敗就喺 Mac 彈通知。
set -uo pipefail
cd "$(dirname "$0")/.." || exit 1
export PATH="/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin"
GIT=(git -c credential.helper= -c 'credential.helper=!gh auth git-credential')
notify() { osascript -e "display notification \"$1\" with title \"柴柴：活動更新失敗\"" >/dev/null 2>&1; }
fail() { echo "FAILED: $1"; notify "$1"; exit 1; }

if [ "${1:-}" != "--pulled" ]; then
  echo "== $(date '+%F %T') start"
  "${GIT[@]}" pull --rebase -q origin main || fail "git pull 失敗"
  # 用啱啱拉落嚟嘅最新版本重新執行，免得 bash 讀住改咗嘅舊檔。
  exec /bin/bash "$0" --pulled
fi

node --test >/dev/null 2>&1 || fail "測試唔過"
problems=()
node scripts/fetch-hkcec.mjs || problems+=("會展")
node scripts/fetch-venues.mjs || problems+=("啟德／亞博／西沙／城市售票網")

changed=()
for file in hkcec.json events.json; do
  "${GIT[@]}" diff --quiet -- "$file" || changed+=("$file")
done
if [ ${#changed[@]} -gt 0 ]; then
  message="Update events (Mac daily): ${changed[*]}"
  "${GIT[@]}" add "${changed[@]}" && "${GIT[@]}" commit -q -m "$message" && "${GIT[@]}" push -q origin main \
    || fail "git push 失敗"
  echo "pushed ${changed[*]}"
else
  echo "no change"
fi

if [ ${#problems[@]} -gt 0 ]; then
  fail "讀唔到${problems[*]}網站（可能改版或者斷網），其他照常更新"
fi
