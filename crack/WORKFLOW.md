# 更新流程：本地 → GitHub → 服务器

唯一真源是 GitHub 仓库 `937bb/vm2api`。本地与服务器都只是它的工作副本。

```
本地（开发/改补丁）  --publish-github.sh-->  937bb/vm2api (main)  --deploy-server.sh-->  服务器
```

## 0. 一次性准备（remote 拓扑）

本地与服务器都把 fork 作为 `fork` remote，上游作为 `upstream`：

```bash
git remote add fork     git@github.com:937bb/vm2api.git      # 我们的仓库（写入目标）
git remote add upstream https://github.com/dofastted/vm2api.git  # 原厂（只读，跟版本用）
```

## 1. 本地改 → 推 GitHub

```bash
cd <本地仓库>
# ...改代码 / 改 crack 工具链...
bash crack/publish-github.sh "feat: xxx"
```

`publish-github.sh` 会：私钥保险检查（`crack/keys.json` 永不入库）→ 提交 → `git push fork HEAD:main`。

## 2. 服务器拉 → 重建 → 验证

```bash
ssh root@84.32.220.70
bash /opt/vm2api/repo/crack/deploy-server.sh
```

`deploy-server.sh` 会：

1. `git fetch fork && git reset --hard fork/main`（服务器只读 GitHub，不再本地改代码）
2. `node crack/apply-patches.mjs`（幂等：GitHub 上已是补丁后代码时全部 skipped）
3. 下载当前版本对应的明文内核 `kin-kernel-crag`（已存在则跳过）
4. `node crack/build-package.mjs` 重建免授权内核包（私钥在服务器本地 `crack/keys.json`，不入库）
5. `deploy/install.sh upgrade --yes` 拉新镜像 / bin / share
6. 重铺免授权包 + `docker compose up -d --force-recreate vm2api`（install.sh 会把 share/crag 换成 vendor 加密包，必须重铺）
7. `wrap-cli/sync` 刷槽内清单 + 打印验证结果（CRAG 额度 / Gemini 状态 / 对外健康）

## 3. 跟原厂新版本

```bash
# 本地
git fetch upstream --tags --depth 1
git checkout -B main upstream/vX.Y.Z      # 或 git rebase 我们的补丁
node crack/apply-patches.mjs              # 锚点不匹配会直接报错，不会静默漏打
git commit -am "chore: sync upstream vX.Y.Z"
bash crack/publish-github.sh
# 服务器
bash /opt/vm2api/repo/crack/deploy-server.sh
```

## 铁律

- **私钥只在本地/服务器本地**：`crack/keys.json`、`crack/crag-license-public.pem` 已被 `crack/.gitignore` 排除，任何提交前都会检查。
- **内核包不入库**：`share/crag/kernels/v2/amd64` 有 339MB，服务器用 `build-package.mjs` 现场重建。
- **不要直接在服务器上改源码**：改了下次 `git reset --hard fork/main` 就没了；所有改动走本地 → GitHub。
- **升级后必验三件事**：`crag-subscription.slot_limit == unlimited`、槽内 `manifest.crack == true`、日志里 `vm2api.org` 出现次数为 0。
