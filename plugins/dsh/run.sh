#!/usr/bin/env bash
# run.sh - DSH 宿主与插件统一管理脚本（仓库唯一事实来源，通过 --link 软链到 ~/.dsh/run.sh）
#
# 一、DSH 宿主管理（全局命令，无需插件名）：
#   run.sh --link                              软链接本脚本到 ~/.dsh/run.sh（已有常规文件自动备份）
#   run.sh -r | --restart [-n | --nohup]       重启 dsh web（杀 3080 端口 + 清理子进程与挂死孤儿 agy --print）
#   run.sh -u | --upgrade [channel|version]    升级 @deepseek-ai/dsh（默认 latest，可选 next/alpha/版本号）
#   run.sh -v | --version                      查看当前安装的 @deepseek-ai/dsh 版本
#   run.sh --create <插件名> [--no-install]     创建插件脚手架（React + Tailwind + shadcn）
#
# 二、插件发布与安装管理（第一个参数为插件目录名）：
#   run.sh <plugin> -d [-r] [-n]               开发：link 源码，可选重启
#   run.sh <plugin> release [major|minor|patch] [--commit] [--tag]
#   run.sh <plugin> release [level] -i|-u [-r] [-n]
#   run.sh <plugin> -i|-u [-r] [-n]            装/升级 .dist/ tarball，可选重启

set -euo pipefail

# ─── 真实脚本路径解析（支持经 ~/.dsh/run.sh 软链调用，兼容 macOS bash 3.2） ───

resolve_script_path() {
  local src="$1" dir target
  while [[ -L "$src" ]]; do
    dir="$(cd -P "$(dirname "$src")" && pwd)"
    target="$(readlink "$src")"
    if [[ "$target" == /* ]]; then
      src="$target"
    else
      src="$dir/$target"
    fi
  done
  dir="$(cd -P "$(dirname "$src")" && pwd)"
  printf '%s/%s\n' "$dir" "$(basename "$src")"
}

INVOKED_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
SCRIPT_PATH="$(resolve_script_path "${BASH_SOURCE[0]:-$0}")"
SCRIPT_DIR="$(dirname "$SCRIPT_PATH")"

PROFILE_DIR="$HOME/.dsh/profiles/web"
DSH_NPX_CACHE="$HOME/.npm/_npx"
DSH_PKG="@deepseek-ai/dsh"
DSH_WEB_PORT="${DSH_WEB_PORT:-3080}"
DSH_RUN_LINK="$HOME/.dsh/run.sh"
DSH_RUN_LOG="$HOME/.dsh/run.log"
AGENT_BOT_DIR="${AGENT_BOT_CONFIG_DIR:-$HOME/.dsh/storages/agentbot}"

# 颜色与输出
RED='\033[0;31m'
GREEN='\033[0;32m'
YELLOW='\033[0;33m'
NC='\033[0m'

log()  { printf '%b[run.sh]%b %s\n' "$GREEN" "$NC" "$*"; }
warn() { printf '%b[run.sh]%b %s\n' "$YELLOW" "$NC" "$*"; }
err()  { printf '%b[run.sh]%b %s\n' "$RED" "$NC" "$*" >&2; }

# ─── node/pnpm 环境补齐（sh 非交互模式不读 .zshrc，需主动加载 nvm/corepack） ───

if [[ -z "${NVM_BIN:-}" ]] && [[ -s "$HOME/.nvm/nvm.sh" ]]; then
  set +e
  . "$HOME/.nvm/nvm.sh" >/dev/null 2>&1
  set -e
fi

ensure_pm() {
  if ! command -v pnpm >/dev/null 2>&1; then
    local _corepack_bin _cp
    _corepack_bin="$(command -v corepack || true)"
    if [[ -z "$_corepack_bin" ]]; then
      for _cp in "$HOME/.nvm/versions/node/"*/bin/corepack; do
        if [[ -x "$_cp" ]]; then
          _corepack_bin="$_cp"
          PATH="$(dirname "$_cp"):$PATH"
          break
        fi
      done
    fi
    if [[ -n "$_corepack_bin" ]] && command -v node >/dev/null 2>&1; then
      mkdir -p "$SCRIPT_DIR/.bin"
      printf '#!/bin/sh\n# run.sh 自动生成（每次运行重建，跨设备通用）\nexec "%s" "%s" pnpm "$@"\n' "$(command -v node)" "$_corepack_bin" > "$SCRIPT_DIR/.bin/pnpm"
      chmod +x "$SCRIPT_DIR/.bin/pnpm"
      PATH="$SCRIPT_DIR/.bin:$PATH"
      log "PATH 中未找到 pnpm，使用 corepack 包装器: $(command -v pnpm) (corepack: $_corepack_bin)"
    fi
  fi

  PM="pnpm"
  PM_RUN_CMD=""
  if ! command -v pnpm >/dev/null 2>&1; then
    if command -v npm >/dev/null 2>&1; then
      PM="npm"
      PM_RUN_CMD="run"
      warn "未找到 pnpm/corepack，降级使用 npm: $(command -v npm)（dsh 插件安装需要 pnpm，仅发布打包可用）"
    else
      err "未找到 pnpm，也无 corepack/npm 可用。请安装 pnpm（npm install -g pnpm）或以 node 自带 corepack 提供"
      exit 1
    fi
  fi
}

# ─── DSH 二进制与 npx 缓存查找 ───

find_npx_cache_dir() {
  local pkg_json
  for pkg_json in "$DSH_NPX_CACHE"/*/node_modules/"$DSH_PKG"/package.json; do
    if [[ -f "$pkg_json" ]]; then
      dirname "$(dirname "$(dirname "$(dirname "$pkg_json")")")"
      return 0
    fi
  done
  return 1
}

find_dsh_bin() {
  if command -v dsh >/dev/null 2>&1; then
    command -v dsh
    return 0
  fi
  local cache_dir found
  cache_dir="$(find_npx_cache_dir || true)"
  if [[ -n "$cache_dir" && -x "$cache_dir/node_modules/.bin/dsh" ]]; then
    echo "$cache_dir/node_modules/.bin/dsh"
    return 0
  fi
  found="$(find "$DSH_NPX_CACHE" -path "*/.bin/dsh" \( -type f -o -type l \) 2>/dev/null | head -1 || true)"
  if [[ -n "$found" && -x "$found" ]]; then
    echo "$found"
    return 0
  fi
  err "找不到 dsh 可执行文件。请先 npm i -g $DSH_PKG 或 npx dsh"
  return 1
}

# ─── 软链接：--link 把本脚本软链到 ~/.dsh/run.sh ───

do_link() {
  chmod +x "$SCRIPT_PATH"
  mkdir -p "$(dirname "$DSH_RUN_LINK")"

  if [[ -L "$DSH_RUN_LINK" ]]; then
    local existing_target
    existing_target="$(resolve_script_path "$DSH_RUN_LINK" 2>/dev/null || true)"
    if [[ "$existing_target" == "$SCRIPT_PATH" ]]; then
      log "已存在软链接: $DSH_RUN_LINK -> $SCRIPT_PATH"
      return 0
    fi
    rm -f "$DSH_RUN_LINK"
  elif [[ -e "$DSH_RUN_LINK" ]]; then
    local backup="${DSH_RUN_LINK}.bak.$(date +%Y%m%d_%H%M%S)"
    mv "$DSH_RUN_LINK" "$backup"
    log "已备份原有文件: $backup"
  fi

  ln -s "$SCRIPT_PATH" "$DSH_RUN_LINK"
  log "已创建软链接: $DSH_RUN_LINK -> $SCRIPT_PATH"
}

# ─── 宿主进程与孤儿 agy --print 精准清理 ───

collect_descendants() {
  local parent="$1" child
  for child in $(pgrep -P "$parent" 2>/dev/null || true); do
    echo "$child"
    collect_descendants "$child"
  done
}

# 精准清理 DSH agent-bot 遗留的孤儿/挂起(T/Z) agy --print 进程，不误杀用户手动交互终端
cleanup_stale_agentbot_agy() {
  local line pid ppid stat cmd cwd is_stale
  ps -axo pid=,ppid=,stat=,command= 2>/dev/null | sed 's/^[[:space:]]*//' | while IFS= read -r line; do
    [[ -z "$line" ]] && continue
    pid="$(printf '%s' "$line" | awk '{print $1}')"
    ppid="$(printf '%s' "$line" | awk '{print $2}')"
    stat="$(printf '%s' "$line" | awk '{print $3}')"
    cmd="$(printf '%s' "$line" | cut -d' ' -f4-)"

    # 只关注 `agy --print`（不动用户交互 TUI、agy --hub、agy server）
    case "$cmd" in
      *"/agy --print"*|"agy --print"*) ;;
      *) continue ;;
    esac

    # 只处理孤儿（PPID=1）或已暂停/僵尸（STAT=T*/Z*）进程
    is_stale=false
    if [[ "$ppid" == "1" ]]; then
      is_stale=true
    elif [[ "$stat" == T* || "$stat" == Z* ]]; then
      is_stale=true
    fi
    [[ "$is_stale" == true ]] || continue

    # 二次确认归属 agent-bot（cwd 在 agentbot 目录下，或带 agent-bot 标准非交互参数）
    cwd="$(lsof -a -d cwd -Fn -p "$pid" 2>/dev/null | sed -n 's/^n//p' | head -1 || true)"
    if [[ "$cwd" == "$AGENT_BOT_DIR"* ]] || [[ "$cmd" == *"--output-format json"* && "$cmd" == *"--dangerously-skip-permissions"* ]]; then
      log "清理挂起/孤儿 agy --print 进程: PID=$pid (PPID=$ppid STAT=$stat)"
      kill -9 "$pid" 2>/dev/null || true
    fi
  done || true
}

# 杀掉监听 $DSH_WEB_PORT 的 dsh web 主进程及其派生的全部子进程，超时补发 SIGKILL
kill_dsh_web() {
  local pids children all_pids p
  pids="$(lsof -nP -iTCP:"$DSH_WEB_PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}' | sort -u || true)"
  if [[ -z "$pids" ]]; then
    log "Port $DSH_WEB_PORT is free"
  else
    children=""
    for p in $pids; do
      children="$children $(collect_descendants "$p")"
    done
    all_pids="$(printf '%s %s\n' "$pids" "$children" | tr ' ' '\n' | grep -E '^[0-9]+$' | sort -u | tr '\n' ' ' || true)"
    log "停止 DSH web（端口 $DSH_WEB_PORT）及子进程: $all_pids"
    # shellcheck disable=SC2086
    kill $all_pids 2>/dev/null || true
    for _ in $(seq 1 10); do
      lsof -nP -iTCP:"$DSH_WEB_PORT" -sTCP:LISTEN >/dev/null 2>&1 || break
      sleep 0.5
    done
    local remain
    remain="$(lsof -nP -iTCP:"$DSH_WEB_PORT" -sTCP:LISTEN 2>/dev/null | awk 'NR>1{print $2}' | sort -u || true)"
    for p in $all_pids $remain; do
      if kill -0 "$p" 2>/dev/null; then
        log "强杀未退出进程: $p"
        kill -9 "$p" 2>/dev/null || true
      fi
    done
  fi
  cleanup_stale_agentbot_agy
}

# 宿主重启（全局模式）：--nohup 后台启动，默认前台 exec（与原 ~/.dsh/run.sh 保持一致）
host_restart() {
  local nohup_mode="$1"
  local dsh_bin
  dsh_bin="$(find_dsh_bin)" || exit 1
  kill_dsh_web
  if [[ "$nohup_mode" == true ]]; then
    mkdir -p "$(dirname "$DSH_RUN_LOG")"
    log "后台启动 DSH web（日志: $DSH_RUN_LOG）"
    nohup "$dsh_bin" web --no-open >>"$DSH_RUN_LOG" 2>&1 &
    log "已启动, pid: $!"
  else
    log "启动 DSH web..."
    exec "$dsh_bin" web --no-open
  fi
}

# 插件安装/开发后的重启（后台启动 + 默认 tail 日志；-n 只后台启动不跟踪）
restart_dsh_web_after_plugin() {
  local dsh_bin
  dsh_bin="$(find_dsh_bin)" || exit 1
  log "重启 dsh web..."
  kill_dsh_web
  nohup "$dsh_bin" web --no-open > /tmp/dsh-web.log 2>&1 &
  if [[ "$DO_NOHUP" == true ]]; then
    log "重启已调度 (pid: $!)，日志: /tmp/dsh-web.log"
  else
    log "web 日志: /tmp/dsh-web.log（Ctrl-C 退出跟踪，web 继续运行）"
    tail -f /tmp/dsh-web.log
  fi
}

# ─── DSH 宿主升级与版本查看（迁自 ~/.dsh/run.sh） ───

semver_gt() {
  local cache_dir="$1" a="$2" b="$3"
  NODE_PATH="$cache_dir/node_modules" node -e '
    let gt; try { gt = require("semver").gt; } catch {}
    const [a, b] = process.argv.slice(1);
    process.exit(gt ? (gt(a, b) ? 0 : 1) : (a > b ? 0 : 1));
  ' "$a" "$b"
}

resolve_dsh_version() {
  local cache_dir="$1" channel="${2:-latest}"
  local tags v out errf err

  tags="$(curl -fsS --max-time 15 "https://registry.npmmirror.com/-/package/$DSH_PKG/dist-tags" 2>/dev/null || true)"
  if [[ -n "$tags" ]]; then
    v="$(echo "$tags" | NODE_PATH="$cache_dir/node_modules" node -e '
      const t = JSON.parse(require("fs").readFileSync(0, "utf8"));
      process.stdout.write(t[process.argv[1]] || "");
    ' "$channel" 2>/dev/null || true)"
    [[ -n "$v" ]] && { echo "$v"; return 0; }
  fi

  errf="$(mktemp -t dsh_resolve.XXXXXX)"
  out="$(curl -fsS --max-time 30 "https://registry.npmmirror.com/$DSH_PKG" 2>"$errf" || true)"
  err="$(cat "$errf" 2>/dev/null)"; rm -f "$errf"
  if [[ -z "$out" ]]; then
    err "registry(npmmirror) 请求失败：${err:-未知错误（检查网络/代理/DNS）}"
    return 1
  fi
  echo "$out" | NODE_PATH="$cache_dir/node_modules" node -e '
    const d = JSON.parse(require("fs").readFileSync(0, "utf8"));
    const ch = process.argv[1];
    const tags = d["dist-tags"] || {};
    let v = tags[ch];
    if (!v && d.versions && d.versions[ch]) v = ch;
    if (!v && (ch === "next" || ch === "alpha")) {
      try {
        const semver = require("semver");
        for (const x of Object.keys(d.versions)) if (semver.gt(x, v || "0.0.0")) v = x;
      } catch {
        v = Object.keys(d.versions).pop() || "";
      }
    }
    if (!v) { process.stderr.write("unknown channel/version: " + ch + "\n"); process.exit(1); }
    process.stdout.write(v);
  ' "$channel" 2>/dev/null
}

host_upgrade() {
  local channel="${1:-latest}"
  local cache_dir current target direction
  cache_dir="$(find_npx_cache_dir || true)"
  if [[ -z "$cache_dir" || ! -d "$cache_dir" ]]; then
    err "未找到 npx 缓存中的 $DSH_PKG，请先运行一次: npx $DSH_PKG --help"
    exit 1
  fi
  current="$(node -p "require('$cache_dir/node_modules/$DSH_PKG/package.json').version")"
  target="$(resolve_dsh_version "$cache_dir" "$channel")" || {
    err "解析通道 '$channel' 失败"
    exit 1
  }
  if semver_gt "$cache_dir" "$current" "$target"; then
    direction="downgrade"
  elif semver_gt "$cache_dir" "$target" "$current"; then
    direction="upgrade"
  else
    direction="same"
  fi
  log "Channel: $channel / Current: $current / Target: $target ($direction)"
  if [[ "$direction" == "same" ]]; then
    log "已是最新版本"
    return 0
  fi
  if [[ "$direction" == "downgrade" ]]; then
    log "降级到 $target，锁定 package.json 版本"
    node -e "const f=process.argv[1],p=require(f);p.dependencies[process.argv[2]]=process.argv[3];require('fs').writeFileSync(f,JSON.stringify(p,null,2)+'\n')" \
      "$cache_dir/package.json" "$DSH_PKG" "$target"
  fi
  log "正在执行 $direction..."
  npm install --prefix "$cache_dir" --cache "${NPM_CACHE:-/tmp/npm-cache}" --no-audit --no-fund "$DSH_PKG@$target"
  log "当前版本: $(node -p "require('$cache_dir/node_modules/$DSH_PKG/package.json').version")"
  log "重启生效: $0 --restart"
}

host_version() {
  local cache_dir pkg
  cache_dir="$(find_npx_cache_dir || true)"
  pkg="${cache_dir:+$cache_dir/node_modules/$DSH_PKG/package.json}"
  if [[ -z "$pkg" || ! -f "$pkg" ]]; then
    err "未找到已安装的 $DSH_PKG（检查 $DSH_NPX_CACHE）"
    exit 1
  fi
  echo "dsh version: $(node -p "require('$pkg').version")"
}

# ─── 插件管理辅助函数 ───

plugin_present() {
  local name="$1"
  [[ -f "$PROFILE_DIR/package.json" ]] || return 1
  python3 -c 'import json,sys; p=json.load(open(sys.argv[1])); sys.exit(0 if sys.argv[2] in (p.get("dependencies") or {}) else 1)' "$PROFILE_DIR/package.json" "$name"
}

prepare_profile_file_deps() {
  local name="$1"
  [[ -f "$PROFILE_DIR/package.json" ]] || return 0
  node "$SCRIPT_DIR/scripts/prepare-profile-deps.mjs" --profile "$PROFILE_DIR" --replace "$name" || exit 1
}

swap_plugin() {
  local dsh_bin="$1" name="$2" spec="$3"
  prepare_profile_file_deps "$name"
  if plugin_present "$name"; then
    npm_config_loglevel=error "$dsh_bin" plugin --profile web remove "$name" || exit 1
  fi
  npm_config_loglevel=error "$dsh_bin" plugin --profile web add "$spec" || exit 1
}

pm_run() {
  if [[ -n "$PM_RUN_CMD" ]]; then
    ( cd "$PLUGIN_DIR" && "$PM" "$PM_RUN_CMD" "$1" )
  else
    ( cd "$PLUGIN_DIR" && "$PM" "$1" )
  fi
}

pm_pack() {
  ( cd "$1" && "$PM" pack --pack-destination "$2" )
}

ensure_node_modules() {
  local dir="$1" label="$2" marker="$3"
  if [[ ! -f "$dir/package.json" ]]; then
    return 0
  fi
  if [[ -e "$dir/$marker" ]]; then
    return 0
  fi
  log "安装 ${label} 依赖（缺少 ${marker}）..."
  ( cd "$dir" && "$PM" install )
}

ensure_build_deps() {
  local has_script=false
  if node -e "const s=require('$PLUGIN_DIR/package.json').scripts||{}; process.exit(s.typecheck||s.build?0:1)" 2>/dev/null; then
    has_script=true
  fi
  if [[ "$has_script" != true ]]; then
    return 0
  fi
  if [[ -f "$PLUGIN_DIR/web/vite.config.ts" || -f "$PLUGIN_DIR/web/vite.config.js" || -f "$PLUGIN_DIR/web/vite.config.mjs" ]]; then
    ensure_node_modules "$SCRIPT_DIR/ui" "ui/" "node_modules/react"
  fi
  ensure_node_modules "$PLUGIN_DIR" "$PLUGIN" "node_modules"
}

PLUGIN=""
PLUGIN_DIR=""

init_plugin() {
  PLUGIN_DIR="$SCRIPT_DIR/$PLUGIN"
  if [[ ! -d "$PLUGIN_DIR" ]]; then
    err "插件目录不存在: $PLUGIN_DIR"
    exit 1
  fi
  if [[ ! -f "$PLUGIN_DIR/package.json" ]]; then
    err "未找到 $PLUGIN/package.json"
    exit 1
  fi
}

get_version() {
  node -e "console.log(require('$PLUGIN_DIR/package.json').version)"
}

get_name() {
  node -e "console.log(require('$PLUGIN_DIR/package.json').name)"
}

bump_version() {
  local level="$1" current
  current="$(get_version)"
  local major minor patch
  IFS='.' read -r major minor patch <<< "$current"
  case "$level" in
    major) major=$((major + 1)); minor=0; patch=0 ;;
    minor) minor=$((minor + 1)); patch=0 ;;
    patch) patch=$((patch + 1)) ;;
    *) err "无效的 bump 级别: $level (可选 major|minor|patch)"; exit 1 ;;
  esac
  echo "${major}.${minor}.${patch}"
}

set_pkg_version() {
  local version="$1"
  node -e "
    const fs = require('fs');
    const p = JSON.parse(fs.readFileSync('$PLUGIN_DIR/package.json', 'utf8'));
    p.version = '$version';
    fs.writeFileSync('$PLUGIN_DIR/package.json', JSON.stringify(p, null, 2) + '\n');
  "
}

find_tarball() {
  local version name tarball
  version="$(get_version)"
  name="$(get_name)"
  tarball="$(cd "$PLUGIN_DIR/.dist" && ls -1 *-"$version".tgz 2>/dev/null | head -1 || true)"
  if [[ -z "$tarball" || ! -f "$PLUGIN_DIR/.dist/$tarball" ]]; then
    err "未找到 tarball: $name-$version.tgz (在 $PLUGIN_DIR/.dist/)"
    err "请先运行: run.sh $PLUGIN release"
    exit 1
  fi
  echo "$PLUGIN_DIR/.dist/$tarball"
}

do_release() {
  local level="$1"
  local current new_version
  current="$(get_version)"
  if [[ "$level" == "keep" ]]; then
    new_version="$current"
    log "发布 $PLUGIN: v${new_version} (使用当前版本，不 bump)"
  else
    new_version="$(bump_version "$level")"
    local tag_suffix=""
    [[ "$DO_TAG" == "true" ]] && tag_suffix=" +tag"
    log "发布 $PLUGIN: $current -> $new_version ($level)${tag_suffix}"
    set_pkg_version "$new_version"
    log "package.json 版本号已更新为 $new_version"
  fi

  ensure_build_deps

  if node -e "process.exit(require('$PLUGIN_DIR/package.json').scripts?.typecheck ? 0 : 1)" 2>/dev/null; then
    log "运行 typecheck..."
    pm_run typecheck
    log "typecheck 通过"
  else
    log "无 typecheck 脚本，跳过"
  fi

  local stage_dir=""
  if node -e "process.exit(require('$PLUGIN_DIR/package.json').scripts?.build ? 0 : 1)" 2>/dev/null; then
    log "编译产物..."
    pm_run build
    stage_dir="$(mktemp -d)"
    rm -rf "$stage_dir"
    mkdir -p "$stage_dir"
    cp "$PLUGIN_DIR/package.json" "$stage_dir/package.json"
    cp -R "$PLUGIN_DIR/dist" "$stage_dir/dist"
    [[ -d "$PLUGIN_DIR/bin" ]] && cp -R "$PLUGIN_DIR/bin" "$stage_dir/bin"
    cp "$PLUGIN_DIR/README.md" "$stage_dir/README.md" 2>/dev/null || true
    sed 's|\./plugins/\([^.]*\)\.ts|./dist/\1.js|g' "$PLUGIN_DIR/cordis.patch.yml" > "$stage_dir/cordis.patch.yml"
    log "暂存目录: $stage_dir"
  else
    log "无 build 脚本，按源码打包"
  fi

  local dist_dir="$PLUGIN_DIR/.dist"
  rm -rf "$dist_dir"
  mkdir -p "$dist_dir"
  log "打包 tarball..."
  local pack_dir="$PLUGIN_DIR"
  [[ -n "$stage_dir" ]] && pack_dir="$stage_dir"
  pm_pack "$pack_dir" "$dist_dir"
  local tarball
  tarball="$(cd "$dist_dir" && ls -1 *-"$new_version".tgz 2>/dev/null | head -1 || true)"
  if [[ -z "$tarball" || ! -f "$dist_dir/$tarball" ]]; then
    err "${PM} pack 未生成 $dist_dir/*-$new_version.tgz"
    exit 1
  fi
  log "tarball: $dist_dir/$tarball"
  rm -rf "$stage_dir"

  if [[ "$DO_COMMIT" == "true" && "$level" != "keep" ]]; then
    (cd "$SCRIPT_DIR" && git add "$PLUGIN/package.json")
    (cd "$SCRIPT_DIR" && git commit -m "chore($PLUGIN): release v$new_version")
    log "git commit 完成"
    log "推送 git commit..."
    (cd "$SCRIPT_DIR" && git push origin main)
  fi
  if [[ "$DO_TAG" == "true" ]]; then
    (cd "$SCRIPT_DIR" && git tag "${PLUGIN}-v$new_version")
    log "git tag ${PLUGIN}-v$new_version 已创建"
    log "推送 git tag..."
    (cd "$SCRIPT_DIR" && git push origin "${PLUGIN}-v$new_version")
  fi
  log "发布完成: $PLUGIN v$new_version"
  echo "$new_version"
}

do_dev() {
  local dsh_bin name version
  dsh_bin="$(find_dsh_bin)" || exit 1
  if [[ "$PM" != "pnpm" ]]; then
    err "dsh 插件开发模式（link）强制依赖 pnpm，当前只有 npm（PM=${PM}）。请先安装 pnpm：npm install -g pnpm"
    exit 1
  fi
  name="$(get_name)"
  version="$(get_version)"
  log "切换到源码模式 (link): $PLUGIN_DIR"
  swap_plugin "$dsh_bin" "$name" "link:$PLUGIN_DIR"
  log "已链接源码: $name v${version} (源码)"
}

do_install() {
  local dsh_bin name version tarball
  dsh_bin="$(find_dsh_bin)" || exit 1
  if [[ "$PM" != "pnpm" ]]; then
    err "dsh 插件安装强制依赖 pnpm，当前只有 npm（PM=${PM}）。请先安装 pnpm：npm install -g pnpm"
    exit 1
  fi
  name="$(get_name)"
  version="$(get_version)"
  tarball="$(find_tarball)"
  log "安装 tarball: $tarball"
  swap_plugin "$dsh_bin" "$name" "$tarball"
  log "安装完成: $name v${version} (tarball)"
}

do_upgrade() {
  local dsh_bin name version tarball
  dsh_bin="$(find_dsh_bin)" || exit 1
  if [[ "$PM" != "pnpm" ]]; then
    err "dsh 插件升级强制依赖 pnpm，当前只有 npm（PM=${PM}）。请先安装 pnpm：npm install -g pnpm"
    exit 1
  fi
  name="$(get_name)"
  version="$(get_version)"
  tarball="$(find_tarball)"
  log "升级到 tarball: $tarball"
  swap_plugin "$dsh_bin" "$name" "$tarball"
  log "升级完成: $name v${version} (tarball)"
}

usage() {
  cat << 'USAGE'
用法：
  一、DSH 宿主管理（全局命令）
    run.sh --link                                  将本脚本软链接到 ~/.dsh/run.sh
    run.sh -r | --restart [-n | --nohup]           重启 dsh web（清理 3080 进程树与孤儿/T态 agy --print）
    run.sh -u | --upgrade [latest|next|alpha|ver]  升级 @deepseek-ai/dsh
    run.sh -v | --version                          查看当前 @deepseek-ai/dsh 版本
    run.sh --create <插件名> [--no-install]        创建插件脚手架（侧边栏 + 主窗口）

  二、插件发布与安装管理
    run.sh <plugin> -d [-r] [-n]                   开发：link 源码，可选重启
    run.sh <plugin> release [major|minor|patch]    发布：bump + pack（不动 git）
    run.sh <plugin> release [level] [--commit] [--tag]
    run.sh <plugin> release [level] -i|-u [-r] [-n]
    run.sh <plugin> -i|-u [-r] [-n]                装/升级 .dist/ tarball，可选重启

选项：
  --link        软链接本仓库 run.sh 到 ~/.dsh/run.sh（原文件自动备份）
  --create      在仓库根创建插件目录。默认 pnpm install 并构建页面；--no-install 只写源码
  -d            开发模式：link 源码到 profile
  release       发布。level 可选：major|minor|patch；不传则用当前版本打包
  --commit/-c   发布时 git commit + push origin main（仅版本有变才提交）
  --tag/-t      发布时打 git tag 并 push（格式：<plugin>-v<version>）
  -i / install  从 .dist/ tarball 安装（按 package.json version 匹配）
  -u / upgrade  全局模式下升级 DSH 宿主；插件模式下从 .dist/ tarball 升级插件
  -r / --restart 重启 dsh web（杀端口进程 + 清理子进程与挂起/孤儿 agy --print）
  -n / --nohup  后台启动 dsh web，不跟踪日志
  -v / --version 查看当前安装的 @deepseek-ai/dsh 版本
  -h / --help   显示帮助

互斥（插件模式）：-d / -i / -u 三选一
USAGE
  exit 0
}

# ─── 参数路由：全局宿主命令 vs 插件命令 ───

# 无参数时：若经 ~/.dsh/run.sh 调用则兼容原行为直接重启；在仓库目录调用则显示帮助
if [[ $# -eq 0 ]]; then
  if [[ "$INVOKED_DIR" == "$HOME/.dsh" ]]; then
    host_restart false
  fi
  usage
fi

case "${1:-}" in
  -h|--help)
    usage
    ;;
  --link)
    do_link
    exit 0
    ;;
  -v|--version)
    host_version
    exit 0
    ;;
  -u|--upgrade)
    host_upgrade "${2:-latest}"
    exit 0
    ;;
  -r|--restart|-n|--nohup)
    GLOBAL_NOHUP=false
    while [[ $# -gt 0 ]]; do
      case "$1" in
        -r|--restart) shift ;;
        -n|--nohup) GLOBAL_NOHUP=true; shift ;;
        -h|--help) usage ;;
        *) err "未知选项: $1"; usage ;;
      esac
    done
    host_restart "$GLOBAL_NOHUP"
    exit 0
    ;;
  --create)
    shift
    CREATE_NAME=""
    CREATE_NO_INSTALL=false
    while [[ $# -gt 0 ]]; do
      case "$1" in
        --no-install) CREATE_NO_INSTALL=true; shift ;;
        -h|--help) usage ;;
        -*) err "未知选项: $1"; exit 1 ;;
        *)
          if [[ -n "$CREATE_NAME" ]]; then
            err "--create 只接受一个插件名"
            exit 1
          fi
          CREATE_NAME="$1"
          shift
          ;;
      esac
    done
    if [[ -z "$CREATE_NAME" ]]; then
      err "用法: run.sh --create <插件名>"
      exit 1
    fi
    log "创建插件: $CREATE_NAME"
    if [[ "$CREATE_NO_INSTALL" == true ]]; then
      node "$SCRIPT_DIR/scripts/create-plugin.mjs" --name "$CREATE_NAME" --no-install
    else
      node "$SCRIPT_DIR/scripts/create-plugin.mjs" --name "$CREATE_NAME"
    fi
    exit 0
    ;;
  -*)
    err "未知全局选项: $1"
    usage
    ;;
esac

# ─── 插件模式 ───

ensure_pm

RELEASE_LEVEL=""
DO_RELEASE=false
DO_DEV=false
DO_INSTALL=false
DO_UPGRADE=false
DO_TAG=false
DO_COMMIT=false
DO_RESTART=false
DO_NOHUP=false

PLUGIN="$1"
shift

while [[ $# -gt 0 ]]; do
  case "$1" in
    release)
      DO_RELEASE=true
      shift
      if [[ $# -gt 0 && "$1" =~ ^(major|minor|patch)$ ]]; then
        RELEASE_LEVEL="$1"
        shift
      else
        RELEASE_LEVEL="keep"
      fi
      ;;
    -d) DO_DEV=true; shift ;;
    -t|--tag) DO_TAG=true; shift ;;
    -c|--commit) DO_COMMIT=true; shift ;;
    -i|install) DO_INSTALL=true; shift ;;
    -u|upgrade) DO_UPGRADE=true; shift ;;
    -r|--restart) DO_RESTART=true; shift ;;
    -n|--nohup) DO_NOHUP=true; shift ;;
    -h|--help) usage ;;
    *) err "未知选项: $1"; usage ;;
  esac
done

local_count=0
[[ "$DO_DEV" == true ]] && local_count=$((local_count + 1))
[[ "$DO_INSTALL" == true ]] && local_count=$((local_count + 1))
[[ "$DO_UPGRADE" == true ]] && local_count=$((local_count + 1))
if [[ $local_count -gt 1 ]]; then
  err "-d / -i / -u 互斥，只能选一个"
  exit 1
fi

init_plugin

if [[ "$DO_RELEASE" == true ]]; then
  do_release "$RELEASE_LEVEL"
fi

if [[ "$DO_DEV" == true ]]; then
  do_dev
fi

if [[ "$DO_INSTALL" == true ]]; then
  do_install
fi

if [[ "$DO_UPGRADE" == true ]]; then
  do_upgrade
fi

if [[ "$DO_RESTART" == true ]]; then
  restart_dsh_web_after_plugin
fi

if [[ "$DO_RELEASE" == false && "$DO_DEV" == false && "$DO_INSTALL" == false && "$DO_UPGRADE" == false && "$DO_RESTART" == false ]]; then
  usage
fi
