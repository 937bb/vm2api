#!/usr/bin/env bash
# Linux 端到端验证：
#   ① node:24 容器里模拟真实槽位 → 自动签发 CRAGL1 设备许可、50 槽位全部有效
#   ② ubuntu:24.04 容器里直接启动明文内核（无任何许可目录）→ 网关 socket 就绪
# 用法： bash crack/e2e-linux.sh
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"

echo "==== ① 槽位许可自动签发 + 无限槽位（node:24 / linux/amd64）===="
docker run --rm --platform linux/amd64 \
  -v "$ROOT":/repo:ro -v "$ROOT/../share-crack-work:/work-root" \
  node:24-bookworm bash -c '
set -e
id -u tester >/dev/null 2>&1 || useradd -m tester
mkdir -p /work/crack
cp /repo/crack/keys.json /work/crack/keys.json
ln -sfn /repo/share /work/share
chmod 600 /work/crack/keys.json
chown -R tester /work
su tester -c "cd /repo && node crack/e2e-in-container.mjs /work"
'

echo
echo "==== ② 明文内核无许可启动（ubuntu 24.04 / glibc 2.39）===="
docker run --rm --platform linux/amd64 -v "$ROOT":/repo:ro ubuntu:24.04 bash -c '
set -e
cat > /tmp/kernel.json <<JSON
{"vm_id":"crack0","socket_path":"/tmp/kin.sock","internal_token":"cracktoken","license_dir":"/tmp/no-such-license-dir","slots":2,"session_slots":2,"transport":"unix_socket_envelope"}
JSON
rm -f /tmp/kin.sock
timeout 12 /repo/share/crag/kernels/v2/amd64/crag-v2 --gateway-worker --config /tmp/kernel.json >/tmp/kernel.log 2>&1 &
for i in $(seq 1 40); do [ -S /tmp/kin.sock ] && break; sleep 0.25; done
if [ -S /tmp/kin.sock ]; then echo "PASS  crag-v2（明文内核）在无许可目录下启动并监听 /tmp/kin.sock"; else echo "FAIL  内核未监听"; fi
echo "---- kernel.log ----"; head -8 /tmp/kernel.log || true
'
