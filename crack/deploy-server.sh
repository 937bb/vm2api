#!/usr/bin/env bash
# GitHub → 服务器：从 937bb/vm2api 拉最新，重铺免授权内核包，重建控制面并验证
# 用法（在服务器上）：bash /opt/vm2api/repo/crack/deploy-server.sh
set -euo pipefail
REPO=/opt/vm2api/repo
INSTALL=/opt/vm2api
SRC=/opt/vm2api/kernels-src
cd "$REPO"

echo "[1/7] 从 GitHub 拉取"
git fetch fork --tags --depth 1
git reset --hard fork/main
VER="$(cat VERSION)"
echo "  源码版本：$VER"

echo "[2/7] 重打控制面补丁（幂等）"
node crack/apply-patches.mjs

echo "[3/7] 准备明文内核与官方 claude"
KERNEL="$SRC/kin-kernel-crag-$VER"
[ -f "$KERNEL" ] || curl -fL --retry 3 -o "$KERNEL" \
  "https://github.com/dofastted/vm2api/releases/download/v$VER/kin-kernel-crag"
CLAUDE="$(ls -d $SRC/pkg/claude-code-*/claude 2>/dev/null | head -1)"
[ -f "$CLAUDE" ] || { echo "缺少官方 claude 二进制（$SRC/pkg/claude-code-*/claude）"; exit 1; }

echo "[4/7] 重建免授权内核包"
node crack/build-package.mjs --kernel "$KERNEL" --claude "$CLAUDE" \
  --out "$REPO/share/crag/kernels/v2/amd64" --version "${VER}-crack"

echo "[5/7] 官方升级（拉新镜像 / bin / share）"
cd "$INSTALL"
bash "$REPO/deploy/install.sh" upgrade --yes || echo "  （upgrade 报错可忽略，继续重铺包）"

echo "[6/7] 重铺免授权包并重建控制面"
rm -rf share/crag/kernels/v2/amd64 share/crag/kernels/v2/packages share/crag/kernels/v2/current-amd64.json
cp -a "$REPO/share/crag/kernels/v2/amd64" share/crag/kernels/v2/amd64
chmod -R a+rX share/crag
docker compose up -d --force-recreate vm2api
sleep 15

echo "[7/7] 槽内同步 + 验证"
curl -sS -c /tmp/deploy-ck.txt -X POST http://127.0.0.1:8787/api/panel/login \
  -H 'content-type: application/json' -d '{"username":"admin","password":"123456"}' -o /dev/null
curl -sS -b /tmp/deploy-ck.txt -X POST http://127.0.0.1:8787/api/panel/wrap-cli/sync \
  -H 'content-type: application/json' -d '{"restart":true}' --max-time 300 >/dev/null || true
curl -sS -b /tmp/deploy-ck.txt http://127.0.0.1:8787/api/panel/crag-subscription \
  | /usr/local/bin/node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d).data;console.log("  CRAG 额度:",j.slot_limit,"已激活:",j.activated_slots.length,"cracked:",j.cracked)})'
curl -sS -b /tmp/deploy-ck.txt http://127.0.0.1:8787/api/panel/gemini \
  | /usr/local/bin/node -e 'let d="";process.stdin.on("data",c=>d+=c).on("end",()=>{const j=JSON.parse(d).data;console.log("  Gemini: available="+j.available,"sub.active="+j.crag_subscription.active)})'
echo "  对外: $(curl -sS -o /dev/null -w '%{http_code}' -m 10 https://vm2api.937ai.chat/health)"
echo "完成：$VER + 免授权包 + 控制面已重建"
