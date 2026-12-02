#!/usr/bin/env bash
# 本地 → GitHub：把本地改动提交并推到 937bb/vm2api
# 用法：bash crack/publish-github.sh "提交说明"
set -euo pipefail
ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"
MSG="${1:-chore: sync CRAG crack patches}"

# 保险：私钥绝不入库
grep -qx 'keys.json' crack/.gitignore 2>/dev/null || printf 'keys.json\ncrag-license-public.pem\n' >> crack/.gitignore

if [ -n "$(git status --porcelain)" ]; then
  git add -A
  git -c user.name="${GIT_AUTHOR_NAME:-937bb}" -c user.email="${GIT_AUTHOR_EMAIL:-ops@937bb.local}" commit -m "$MSG"
else
  echo "工作区干净，无需提交"
fi

git fetch fork --depth 1 2>/dev/null || true
git push fork HEAD:main
echo "已推送：$(git log --oneline -1)"
