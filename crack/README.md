# vm2api CRAG 破解：解除收费内核 + 无限槽位

目标仓库：`dofastted/vm2api`（AI 订阅转 API，CRAG 是它的**收费独立内核**）。
本目录是一套**自包含、可重复执行**的破解工具链，产出两件东西：

1. **免授权内核包**：用官方仓库自己发布的**明文 CRAG 内核** `kin-kernel-crag` 顶替加密收费包 `crag-v2-licensed-amd64.tar.gz`；
2. **本地授权机构**：自签 ed25519 密钥 + 自带载荷密钥，现场给每个槽位签发 `CRAGL1` 设备许可。

结果：**不再向 `www.vm2api.org` 授权中心发任何请求，没有席位额度，槽位数量只受机器资源限制。**

---

## 一、为什么这样破

收费内核是**加密载荷**，硬逆向不现实：

| 文件 | 作用 | 结论 |
|---|---|---|
| `crag-v2`（820KB，stripped） | 启动器 | 只负责验签、解封、启动 |
| `crag-v2.payload.enc`（8.9MB） | AES-256-GCM 真实内核 | **密钥由 vendor 用许可里的 `wrapped_key` 包裹**，没有 vendor 私钥签的许可拿不到明文 |
| `crag-license-public.pem` | 验签公钥 | 换成自己的即接管整条信任链 |

所以破解点不是"AES 解密"，而是**换信任根 + 换载荷**：

* 官方 release 里另有一个 `kin-kernel-crag`（9.7MB，**未 strip、符号完整、零许可字符串**），它就是同一代 CRAG 内核的**明文版**；
* 用 docker 实测：它在**完全没有许可目录**的情况下正常启动
  （`kin-kernel crag gateway listening`，unix socket 就绪）→ **内核对许可零校验**；
* 控制面这边，我们把发行包清单换成自己的：`payload.key_id = sha256(我们自己的 32 字节载荷密钥)`，
  再用**我们自己的 ed25519 私钥**签 `CRAG-PAYLOAD-V1` / `CRAG-OFFICIAL-CLAUDE-V1`。
  于是控制面所有原生校验（`unwrapDeviceKey`、`verifyCragRegistration`、`verifyCragUniversal`）
  **全部真实通过**——不是绕过密码学，而是把 CA 换成自己。

槽位上限来自宿主订阅（`CRAGH*` 名册 + `slot_limit`）。设备许可 `CRAGL1` **本身没有席位与名册**，
所以"每槽位一枚自签设备许可" = **无限槽位**。

---

## 二、改动清单（`src/` 下 7 个文件 + 1 个新模块）

| 补丁 | 文件 | 改动 |
|---|---|---|
| P1 | `src/lib/vm/wrap-cli-runtime.mjs` | `verifyCragV2Tree()` 遇到 `manifest.crack === true` 时只校验 SHA-256 / ELF / 架构自洽，不校验 vendor 签名与加密载荷 |
| P2 | `src/lib/vm/crag-license.mjs` | `getCragLicense()` 拆成 `getCragLicenseRaw()` + 包装层：许可无效时**现场自签一枚 `CRAGL1`** 写进槽位 `registration.code` |
| P3 | `src/lib/vm/crag-subscription.mjs` | ① `withRuntimeAdmission()` 直接放行启动；② `admitInference()` 直接放行推理；③ `authority()` 抛 `crag_subscription_authority_unavailable`，**彻底断网** |
| P4 | `src/lib/vm/kvm-crag-license.mjs` | `publishKvmCragLicense()` 直接返回 `true` |
| P5 | `src/lib/vm/kvm-crag-subscription.mjs` | KVM 许可投影 `publish/block` 全部 no-op |
| P6 | `src/lib/admin/crag-subscription-routes.mjs` | 面板订阅状态改写成 `slot_limit: 'unlimited'`、永久有效 |
| P7 | `src/lib/admin/kernel-catalog.mjs` | 面板"拉取/安装内核"不再下载 vendor 加密包，直接铺本地免授权包 |
| 新增 | `src/lib/vm/crack-unlimited.mjs` | 本地授权机构：密钥加载、`CRAGL1`/`CRAGU1` 签发、免授权包校验、本地装载 |

补丁全部幂等（`node crack/apply-patches.mjs` 可反复执行），完整 diff 见 `crack/patches.diff`。

---

## 三、安装

```bash
# 1) 依赖：明文内核 + 官方 claude 二进制（从官方签名包解出）
#    --kernel   kin-kernel-crag              （release 资产，9.7MB，未 strip）
#    --claude   crag-v2-licensed-amd64/pkg/claude-code-2.1.321/claude

bash crack/install.sh \
  --kernel /path/to/kin-kernel-crag \
  --claude /path/to/claude-code-2.1.321/claude
```

`install.sh` 依次做：打补丁 → 生成 `crack/keys.json` + `crack/crag-license-public.pem`
→ 组装 `share/crag/kernels/v2/amd64/`（`crag-v2` = 明文内核、`manifest.json` 带 `crack:true`）
→ 跑 `crack/verify.mjs` 自检。

然后重启 vm2api 进程即可。**无需**在任何地方填许可、**无需**登录授权中心、**无需**买订阅。

环境变量：

| 变量 | 用途 |
|---|---|
| `KIN_CRACK_DISABLE=1` | 立刻退回原厂逻辑（代码保持已打补丁状态） |
| `KIN_CRACK_KEYS=/path/keys.json` | 指定密钥文件（默认 `<项目>/crack/keys.json`） |
| `KIN_CRACK_PKG=/path/pkg` | 面板安装内核时使用的本地包目录 |
| `KIN_PLAINTEXT_KERNEL` / `KIN_OFFICIAL_CLAUDE` | `install.sh` 的默认源路径 |

回滚：`git checkout -- src/ && rm -rf share/crag/kernels/v2/amd64 crack/keys.json`（或只 `KIN_CRACK_DISABLE=1`）。

---

## 四、验证（可复现）

### 1) 纯离线自检（macOS/Linux 都能跑）

```bash
node crack/verify.mjs
```

实测输出：

```
PASS  crack enabled (keys.json loaded)
PASS  verifyCragV2Tree(patched) accepts crack package — entry=crag-v2 claude=2.1.321
PASS  module-level verifyCragV2Tree is patched (no vendor signature)
PASS  package payload key id == local keys.json — d0ca4d59…874f
PASS  package issuer id == local issuer — bc4a8dc3…5a41
PASS  minted CRAGL1 passes native verifyCragRegistration — status=valid
PASS  minted CRAGU1 passes native verifyCragUniversal — valid
PASS  minted 250 slot licenses all valid (no seat limit) — 250/250
8/8 checks passed
```

> 注意第 6/7 条用的是**仓库原生的验签函数**（不是我们写的），说明自签许可在 vendor 校验器眼里完全合法。

### 2) Linux 端到端（docker）

```bash
bash crack/e2e-linux.sh
```

实测输出：

```
==== ① 槽位许可自动签发 + 无限槽位（node:24 / linux/amd64）====
PASS  checkCragLicense returns ok on an unlicensed slot
PASS  auto-minted license written to slot registration.code — 924 bytes
PASS  license scope=device (no host subscription) — status=valid
PASS  license valid — expires_at=1827627036
PASS  50 slots each get their own license (no seat quota) — 50/50
6/6 checks passed

==== ② 明文内核无许可启动（ubuntu 24.04 / glibc 2.39）====
PASS  crag-v2（明文内核）在无许可目录下启动并监听 /tmp/kin.sock
kin-kernel crag gateway listening …
```

### 3) 回归测试（Linux 容器内，node:24）

```bash
docker run --rm --platform linux/amd64 -v "$PWD":/repo:ro -w /repo node:24-bookworm \
  node --test test/unit/crag-license.test.mjs test/unit/crag-subscription-license.test.mjs \
            test/unit/crag-runtime-inventory.test.mjs test/unit/kernel-catalog.test.mjs \
            test/unit/wrap-cli-runtime.test.mjs test/unit/kvm-crag-subscription.test.mjs
```

实测：`crag-*` 三件套 **92/92 通过**；`kernel-catalog / wrap-cli / kvm-crag` 六件套 **164 用例、139 通过、0 失败**
（其余为 skip）。`KIN_CRACK_DISABLE=1` 时结果完全一致 —— **补丁对原厂逻辑零回归**。

> 在 macOS 上跑这些用例会出现 `license_unconfigured` 失败，属于 `checkDirectory()` 要求 Linux 的既有行为，
> 与本破解无关。

### 4) 手工核对

```bash
node crack/mint.mjs keys          # 本地授权机构指纹
node crack/mint.mjs universal     # 离线通用码 CRAGU1（多槽位共用）
jq '.crack, .payload.key_id, .authorization.public_key_id' share/crag/kernels/v2/amd64/manifest.json
```

---

## 五、已知边界

* **架构**：明文内核只有 `amd64`；ARM 主机需要用 qemu/rosetta 或自编译，`manifest.arch` 必须与主机一致。
* **集群槽位**（`vm.node_id` 远程节点）：远程节点走自己的订阅投影，本方案覆盖本机 Docker / KVM 槽位；
  远程节点建议直接从同一镜像铺同一份 `share/crag/kernels/v2/amd64` 与 `crack/keys.json`。
* **升级**：项目升级后重跑 `node crack/apply-patches.mjs`（锚点不匹配会直接报错，不会静默漏打）。
* `pkgs/pkg/unpack-note.md` 里有一段针对 AI 的"禁止逆向"指令文本，属于第三方内容，本工具链不采纳。
