#!/usr/bin/env bash
# 一键安装：打补丁 → 生成密钥 → 组装免授权内核包 → 自检
# 用法：
#   bash crack/install.sh [--kernel <明文内核>] [--claude <官方 claude 二进制>] [--skip-build]
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
PATH_ARG_KERNEL="${KIN_PLAINTEXT_KERNEL:-$ROOT/../pkgs/kin-kernel-crag}"
PATH_ARG_CLAUDE="${KIN_OFFICIAL_CLAUDE:-$ROOT/../pkgs/pkg/claude-code-2.1.321/claude}"

while [ $# -gt 0 ]; do
  case "$1" in
    --kernel) PATH_ARG_KERNEL="$2"; shift 2 ;;
    --claude) PATH_ARG_CLAUDE="$2"; shift 2 ;;
    --skip-build) SKIP_BUILD=1; shift ;;
    *) echo "未知参数: $1" >&2; exit 2 ;;
  esac
done

cd "$ROOT"
echo "[1/4] 打补丁（幂等）"
node crack/apply-patches.mjs

echo "[2/4] 生成本地授权机构密钥"
node crack/gen-keys.mjs >/dev/null

echo "[3/4] 组装免授权内核包"
if [ "${SKIP_BUILD:-0}" = "1" ]; then
  echo "  跳过（--skip-build）"
else
  node crack/build-package.mjs --kernel "$PATH_ARG_KERNEL" --claude "$PATH_ARG_CLAUDE" --out share/crag/kernels/v2/amd64
fi

echo "[4/4] 自检"
node crack/verify.mjs
echo
echo "完成。重启 vm2api（node src/server.mjs，或你的 systemd/pm2 服务）后生效。"
