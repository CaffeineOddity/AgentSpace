#!/bin/bash
set -euo pipefail

url="${1:-}"
rest="${url#*://}"
rest="${rest%%\?*}"
rest="${rest%%#*}"
action="${rest%%/*}"

case "$action" in
  collect|publish|ping) ;;
  *)
    echo "未知动作" >&2
    exit 1
    ;;
esac

root="$(cd "$(dirname "$0")" && pwd)"
found=""
for _ in 1 2 3 4 5 6 7 8; do
  if [[ -f "$root/package.json" ]]; then
    found="$root"
    break
  fi
  root="$(dirname "$root")"
done
if [[ -z "$found" ]]; then
  echo "找不到仓库" >&2
  exit 1
fi

log="$found/.claude/skills/news-radar/out/run.log"
mkdir -p "$(dirname "$log")"

# The URL handler starts with a minimal PATH. nvm lives in the user shell
# startup file, so load it here before pnpm's node shebang.
export PATH="/opt/homebrew/bin:/usr/bin:/bin:/usr/sbin:/sbin"
if [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  export NVM_DIR="$HOME/.nvm"
  set +u
  # shellcheck disable=SC1091
  . "$NVM_DIR/nvm.sh"
  set -u
fi
if ! command -v node >/dev/null 2>&1 || ! command -v pnpm >/dev/null 2>&1; then
  echo "找不到 node 或 pnpm" >&2
  exit 1
fi

set +e
(
  cd "$found"
  pnpm exec tsx .claude/skills/news-radar/scripts/run-action.ts "$action"
) >"$log" 2>&1
code=$?
set -e

if [[ "$code" -ne 0 ]]; then
  msg="$(grep '^ERROR ' "$log" | tail -n 1 || true)"
  msg="${msg#ERROR }"
  if [[ -z "$msg" ]]; then
    msg="$(tail -n 1 "$log" || true)"
  fi
  if [[ -z "$msg" ]]; then
    msg="失败"
  fi
  printf '%s\n' "$msg" >&2
  exit "$code"
fi

if [[ "$action" != "ping" ]]; then
  printf 'RELOAD\n'
fi
printf 'ok\n'
