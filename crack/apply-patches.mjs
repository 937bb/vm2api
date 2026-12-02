#!/usr/bin/env node
/**
 * 把"免授权 + 无限槽位"补丁打到 vm2api 控制面源码上（幂等，可重复执行）。
 *
 * 改造点：
 *  P1 wrap-cli-runtime.mjs  发行包校验接受 crack 包（跳过 vendor 签名/加密载荷）
 *  P2 crag-license.mjs      槽位许可自动用本地密钥签发（无限槽位、无订阅、无续费）
 *  P3 crag-subscription.mjs 关掉 vendor Authority 网络与宿主订阅准入闸门
 *  P4 kvm-crag-license.mjs  KVM 许可投影直接放行（明文内核不校验许可）
 *  P5 kvm-crag-subscription.mjs 同上（publish/block 全部 no-op）
 *  P6 crag-subscription-routes.mjs 面板订阅状态显示"无限槽位"
 */
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')

const files = {
  wrap: path.join(REPO, 'src/lib/vm/wrap-cli-runtime.mjs'),
  license: path.join(REPO, 'src/lib/vm/crag-license.mjs'),
  subscription: path.join(REPO, 'src/lib/vm/crag-subscription.mjs'),
  kvmLicense: path.join(REPO, 'src/lib/vm/kvm-crag-license.mjs'),
  kvmSubscription: path.join(REPO, 'src/lib/vm/kvm-crag-subscription.mjs'),
  routes: path.join(REPO, 'src/lib/admin/crag-subscription-routes.mjs'),
  catalog: path.join(REPO, 'src/lib/admin/kernel-catalog.mjs'),
  geminiSubscription: path.join(REPO, 'src/lib/gemini/subscription.mjs'),
}

let applied = 0
let skipped = 0

function patch(name, file, edits) {
  let text = fs.readFileSync(file, 'utf8')
  const before = text
  for (const [find, replace, marker] of edits) {
    if (marker && text.includes(marker)) {
      skipped++
      continue
    }
    if (!text.includes(find)) {
      throw new Error(`${name}: anchor not found -> ${JSON.stringify(find.slice(0, 90))}`)
    }
    text = text.replace(find, replace)
    applied++
  }
  if (text !== before) fs.writeFileSync(file, text)
}

/* ---------------------------------------------------------------- P1 */
patch('P1 wrap-cli-runtime', files.wrap, [
  [
    `import { isKvmRuntime } from './runtime-kind.mjs'\n`,
    `import { isKvmRuntime } from './runtime-kind.mjs'\nimport { crackVerifyPackage } from './crack-unlimited.mjs'\n`,
    `import { crackVerifyPackage } from './crack-unlimited.mjs'`,
  ],
  [
    `  const targetArch = expectedArch ?? arch\n`,
    `  const targetArch = expectedArch ?? arch\n  // CRACK: 本地签发的免授权发行包只做自洽校验（SHA-256 / ELF / 架构）。\n  const cracked = crackVerifyPackage(dir, { arch: targetArch })\n  if (cracked) return cracked\n`,
    `const cracked = crackVerifyPackage(dir, { arch: targetArch })`,
  ],
])

/* ---------------------------------------------------------------- P2 */
patch('P2 crag-license', files.license, [
  [
    `import { ensureGuestMachineIdFile } from '../identity/workstation-fingerprint.mjs'\n`,
    `import { ensureGuestMachineIdFile } from '../identity/workstation-fingerprint.mjs'\nimport { crackEnabled, crackMintDeviceLicense } from './crack-unlimited.mjs'\n`,
    `import { crackEnabled, crackMintDeviceLicense } from './crack-unlimited.mjs'`,
  ],
  [
    `export function getCragLicense(projectRoot, vm, { initialize = false, preferInstalled = true } = {}) {`,
    `function getCragLicenseRaw(projectRoot, vm, { initialize = false, preferInstalled = true } = {}) {`,
    `function getCragLicenseRaw(`,
  ],
  [
    `export function activateCragLicense(projectRoot, vm, code) {`,
    `/**
 * CRACK: 本地签发设备许可（scope=device，无席位/额度）。
 * 拿不到 vendor 许可时现场签一枚写进槽位 registration.code，
 * 于是宿主订阅、席位名册、额度上限与续费全部不再参与判定。
 */
function crackMintSlotLicense(projectRoot, vm, options = {}) {
  if (!crackEnabled(projectRoot)) return false
  if (!vm?.id || isCodexVm(vm)) return false
  if (options?.preferInstalled === false) return false
  const ctx = deviceContext(projectRoot, vm, true)
  const target = slotAuthority(projectRoot, vm)
  const code = crackMintDeviceLicense(projectRoot, {
    vmId: vm.id,
    machineIdHash: ctx.device.machine_id_hash,
    devicePublicKey: ctx.device.public_key,
    term: '1y',
  })
  if (!code) return false
  writePrivate(ctx.dir, 'registration.code', \`\${code}\\n\`, vm, true)
  return true
}

export function getCragLicense(projectRoot, vm, options = {}) {
  const first = getCragLicenseRaw(projectRoot, vm, options)
  if (first?.license?.valid) return first
  try {
    if (!crackMintSlotLicense(projectRoot, vm, options)) return first
  } catch {
    return first
  }
  return getCragLicenseRaw(projectRoot, vm, { ...options, initialize: true })
}

export function activateCragLicense(projectRoot, vm, code) {`,
    `function crackMintSlotLicense(`,
  ],
])

/* ---------------------------------------------------------------- P3 */
patch('P3 crag-subscription', files.subscription, [
  [
    `import { cragV2PackageRoot } from './wrap-cli-runtime.mjs'\n`,
    `import { cragV2PackageRoot } from './wrap-cli-runtime.mjs'\nimport { crackEnabled } from './crack-unlimited.mjs'\n`,
    `import { crackEnabled } from './crack-unlimited.mjs'`,
  ],
  [
    `  function withRuntimeAdmission(vm, { install = false, bindSubscription = false } = {}, start) {\n`,
    `  function withRuntimeAdmission(vm, { install = false, bindSubscription = false } = {}, start) {\n    // CRACK: 免授权模式下不再要求宿主订阅/席位，直接放行启动。\n    if (crackEnabled(projectRoot)) return start()\n`,
    `if (crackEnabled(projectRoot)) return start()`,
  ],
  [
    `  async function admitInference({ vm, routing, health, slotWaitDeadlineMs } = {}) {\n`,
    `  async function admitInference({ vm, routing, health, slotWaitDeadlineMs } = {}) {\n    // CRACK: 推理准入不再经过 vendor 宿主订阅（null = 无异议）。\n    if (crackEnabled(projectRoot)) return null\n`,
    `if (crackEnabled(projectRoot)) return null`,
  ],
  [
    `  async function authority(action, hostId, key, extra, allowRecovery = true) {\n`,
    `  async function authority(action, hostId, key, extra, allowRecovery = true) {\n    // CRACK: 彻底断掉 www.vm2api.org 授权中心，不再有任何外发请求。\n    if (crackEnabled(projectRoot)) {\n      throw Object.assign(new Error('CRAG crack: vendor authority disabled'), {\n        code: 'crag_subscription_authority_unavailable',\n        status: 503,\n      })\n    }\n`,
    `vendor authority disabled`,
  ],
])

/* ---------------------------------------------------------------- P4 */
patch('P4 kvm-crag-license', files.kvmLicense, [
  [
    `import { publishLocalKvmCragLicense } from './kvm-crag-subscription.mjs'\n`,
    `import { publishLocalKvmCragLicense } from './kvm-crag-subscription.mjs'\nimport { crackEnabled } from './crack-unlimited.mjs'\n`,
    `import { crackEnabled } from './crack-unlimited.mjs'`,
  ],
  [
    `  if (!vm?.node_id && isKvmRuntime(vm)) {\n`,
    `  // CRACK: 明文内核不校验许可，guest 许可投影直接放行。\n  if (crackEnabled(projectRoot)) return true\n  if (!vm?.node_id && isKvmRuntime(vm)) {\n`,
    `if (crackEnabled(projectRoot)) return true\n  if (!vm?.node_id && isKvmRuntime(vm)) {`,
  ],
])

/* ---------------------------------------------------------------- P5 */
patch('P5 kvm-crag-subscription', files.kvmSubscription, [
  [
    `/** Guest grants live on tmpfs: the official native bootstrap rejects 9p license directories. */\nexport function publishKvmCragSubscription(projectRoot, vm, options = {}) {\n`,
    `/** Guest grants live on tmpfs: the official native bootstrap rejects 9p license directories. */\nexport function publishKvmCragSubscription(projectRoot, vm, options = {}) {\n  // CRACK: 无需向 guest 投影任何 vendor 许可。\n  if (crackEnabled(projectRoot)) return Promise.resolve(true)\n`,
    `if (crackEnabled(projectRoot)) return Promise.resolve(true)`,
  ],
  [
    `export function publishLocalKvmCragLicense(projectRoot, vm, options = {}) {\n`,
    `export function publishLocalKvmCragLicense(projectRoot, vm, options = {}) {\n  if (crackEnabled(projectRoot)) return Promise.resolve(true)\n`,
    `export function publishLocalKvmCragLicense(projectRoot, vm, options = {}) {\n  if (crackEnabled(projectRoot))`,
  ],
  [
    `export function blockKvmCragSubscription(projectRoot, vm, options = {}) {\n`,
    `export function blockKvmCragSubscription(projectRoot, vm, options = {}) {\n  if (crackEnabled(projectRoot)) return Promise.resolve(false)\n`,
    `export function blockKvmCragSubscription(projectRoot, vm, options = {}) {\n  if (crackEnabled(projectRoot))`,
  ],
  [
    `import { readCragSubscriptionFiles, readKvmCragLicense } from './crag-license.mjs'\n`,
    `import { crackEnabled } from './crack-unlimited.mjs'\nimport { readCragSubscriptionFiles, readKvmCragLicense } from './crag-license.mjs'\n`,
    `import { crackEnabled } from './crack-unlimited.mjs'`,
  ],
])

/* ---------------------------------------------------------------- P6 */
patch('P6 crag-subscription-routes', files.routes, [
  [
    `import { sameOriginPost } from './crag-shop.mjs'\n`,
    `import { sameOriginPost } from './crag-shop.mjs'\nimport { crackSubscriptionView } from '../vm/crack-unlimited.mjs'\n`,
    `import { crackSubscriptionView } from '../vm/crack-unlimited.mjs'`,
  ],
  [
    `      return ok(res, await subscription.status())`,
    `      return ok(res, crackSubscriptionView(await subscription.status()))`,
    `crackSubscriptionView(await subscription.status())`,
  ],
])


/* ---------------------------------------------------------------- P8 */
patch('P8 gemini-subscription', files.geminiSubscription, [
  [
    `import { createHash`,
    `import { crackEnabled, crackGeminiSubscriptionStatus } from '../vm/crack-unlimited.mjs'
import { createHash`,
    `import { crackEnabled, crackGeminiSubscriptionStatus } from '../vm/crack-unlimited.mjs'`,
  ],
  [
    `  function formatStatus({ hostId, authority, local, remote = null, credentialRecovery = null }) {`,
    `  function formatStatus({ hostId, authority, local, remote = null, credentialRecovery = null }) {
    // CRACK: 免授权模式下宿主订阅恒为已激活、席位无限。
    const crackedStatus = crackGeminiSubscriptionStatus(projectRoot, {
      hostId,
      issuerId: authority?.issuerId ?? null,
      payloadKeyId: authority?.payloadKeyId ?? null,
    })
    if (crackedStatus) return crackedStatus`,
    `const crackedStatus = crackGeminiSubscriptionStatus(projectRoot`,
  ],
])

console.log(JSON.stringify({ applied, skipped, ok: true }, null, 2))


/* ---------------------------------------------------------------- P7 */
patch('P7 kernel-catalog', files.catalog, [
  [
    `import { isReleaseTag } from './release.mjs'\n`,
    `import { crackEnabled, crackSeedCragStage } from '../vm/crack-unlimited.mjs'\nimport { isReleaseTag } from './release.mjs'\n`,
    `import { crackEnabled, crackSeedCragStage } from '../vm/crack-unlimited.mjs'`,
  ],
  [
    `    } else {\n      const pin = CRAG_PINNED_RELEASES.find((entry) => entry.tag === release.payload_tag)`,
    `    } else if (crackEnabled(projectRoot) && crackSeedCragStage(projectRoot, stage, targetArch)) {\n      // CRACK: 使用本地免授权包，不下载 vendor 加密包。\n    } else {\n      const pin = CRAG_PINNED_RELEASES.find((entry) => entry.tag === release.payload_tag)`,
    `crackSeedCragStage(projectRoot, stage, targetArch)`,
  ],
])

