#!/usr/bin/env bash
set -euo pipefail

TARGET_DIR="${HOME}/.gemini/config/plugins"
REPO="thunderning/antigravity-pm-kit"
BRANCH="main"
SKIP_GATE=0
SKIP_TESTS=0
SKIP_BEAUTIFY=0
RULES_ONLY=0

while [ $# -gt 0 ]; do
  case "$1" in
    --target)
      TARGET_DIR="$2"
      shift 2
      ;;
    --repo)
      REPO="$2"
      shift 2
      ;;
    --branch)
      BRANCH="$2"
      shift 2
      ;;
    --skip-gate)
      SKIP_GATE=1
      shift
      ;;
    --skip-tests)
      SKIP_TESTS=1
      shift
      ;;
    --skip-beautify)
      SKIP_BEAUTIFY=1
      shift
      ;;
    --rules-only)
      RULES_ONLY=1
      shift
      ;;
    -h|--help)
      echo "Usage: ./install.sh [--target DIR] [--skip-gate] [--skip-tests] [--skip-beautify] [--rules-only]"
      exit 0
      ;;
    *)
      echo "Unknown option: $1" >&2
      exit 1
      ;;
  esac
done

step() {
  printf '\n==> %s\n' "$1"
}

if [ "$RULES_ONLY" -eq 0 ]; then
  if ! command -v node >/dev/null 2>&1 || ! command -v npm >/dev/null 2>&1; then
    echo "Error: Node.js 20+ and npm are required. Please install from https://nodejs.org/." >&2
    exit 1
  fi
fi

TEMP_DIR=""
cleanup() {
  if [ -n "$TEMP_DIR" ] && [ -d "$TEMP_DIR" ]; then
    rm -rf "$TEMP_DIR"
  fi
}
trap cleanup EXIT

SCRIPT_DIR=""
if [ -n "${BASH_SOURCE[0]:-}" ] && [ -f "${BASH_SOURCE[0]}" ]; then
  SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
fi

SOURCE_ROOT=""
if [ -n "$SCRIPT_DIR" ] && [ -f "$SCRIPT_DIR/plugins/pm-task-board/plugin.json" ]; then
  SOURCE_ROOT="$SCRIPT_DIR"
  step "使用本地仓库目录安装：$SOURCE_ROOT"
else
  TEMP_DIR="$(mktemp -d)"
  TAR_URL="https://github.com/${REPO}/archive/refs/heads/${BRANCH}.tar.gz"
  step "下载 ${TAR_URL} ..."
  curl -fsSL "$TAR_URL" -o "$TEMP_DIR/repo.tar.gz"
  tar -xzf "$TEMP_DIR/repo.tar.gz" -C "$TEMP_DIR"
  SOURCE_ROOT="$(find "$TEMP_DIR" -mindepth 1 -maxdepth 1 -type d | head -n 1)"
  if [ -z "$SOURCE_ROOT" ] || [ ! -f "$SOURCE_ROOT/plugins/pm-task-board/plugin.json" ]; then
    echo "Error: archive missing plugins/pm-task-board/plugin.json" >&2
    exit 1
  fi
fi

mkdir -p "$TARGET_DIR"

BOARD_DST="${TARGET_DIR}/pm-task-board"
if [ "$RULES_ONLY" -eq 1 ]; then
  if [ -f "${BOARD_DST}/plugin.json" ]; then
    step "快速同步 pm-task-board 规则 -> ${BOARD_DST}/rules/AGENTS.md"
    mkdir -p "${BOARD_DST}/rules"
    cp "$SOURCE_ROOT/plugins/pm-task-board/rules/AGENTS.md" "${BOARD_DST}/rules/AGENTS.md"
  else
    step "本机尚未安装 pm-task-board，跳过其规则同步（去掉 --rules-only 可完整安装）。"
  fi
else
  step "安装 pm-task-board -> ${BOARD_DST}"
  rm -rf "$BOARD_DST"
  cp -R "$SOURCE_ROOT/plugins/pm-task-board" "$BOARD_DST"

  (
    cd "$BOARD_DST"
    step "安装依赖并构建 pm-task-board (npm ci && npm run build)..."
    npm ci --no-audit --no-fund
    npm run build
    if [ "$SKIP_TESTS" -eq 0 ]; then
      step "运行自检单测 (npm test)..."
      npm test
    fi
  )
fi

if [ "$SKIP_GATE" -eq 0 ]; then
  GATE_DST="${TARGET_DIR}/pm-codex-gate"
  step "安装 pm-codex-gate -> ${GATE_DST}"
  rm -rf "$GATE_DST"
  cp -R "$SOURCE_ROOT/plugins/pm-codex-gate" "$GATE_DST"
fi

if [ "$SKIP_BEAUTIFY" -eq 0 ] && [ -f "$SOURCE_ROOT/scripts/sync-beautify.mjs" ] && command -v node >/dev/null 2>&1; then
  step "检测并同步 AGY Beautify 角色预设、超时(540s)与默认思考强度(high)..."
  node "$SOURCE_ROOT/scripts/sync-beautify.mjs"
fi

cat <<EOF

同步/安装完成！
  插件目录: ${TARGET_DIR}
  数据目录: ~/.gemini/config/plugin-data/pm-task-board (升级不会覆盖已有任务)

接下来：
  1. 重启 Antigravity App（若此前已安装，在 Plugins -> Installed -> pm-task-board -> MCP 重载服务即可）。
  2. 在 Plugins 确认 pm-task-board 与 pm-codex-gate 已启用。
  3. 在任意对话说“打开任务看板”或从右侧辅助栏 + 菜单打开 PM Task Board。
EOF
