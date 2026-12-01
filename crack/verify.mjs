#!/usr/bin/env node
/**
 * 端到端验证（完全离线，不需要 vendor 授权中心）：
 *   1. 免授权发行包能通过补丁后的 verifyCragV2Tree
 *   2. 发行包的 keyId / issuer 来自我们自己的密钥
 *   3. 现场签发的 CRAGL1 设备许可能通过原生 verifyCragRegistration
 *   4. 离线 CRAGU1 通用码能通过原生 verifyCragUniversal
 *   5. 连续签发 250 个槽位许可全部有效 —— 席位额度不再存在
 */
import crypto from 'node:crypto'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const pkg = path.join(REPO, 'share/crag/kernels/v2/amd64')

const { verifyCragV2Tree } = await import(path.join(REPO, 'src/lib/vm/wrap-cli-runtime.mjs'))
const { cragTargetIds, verifyCragRegistration, verifyCragUniversal } = await import(
  path.join(REPO, 'src/lib/vm/crag-license.mjs')
)
const crack = await import(path.join(REPO, 'src/lib/vm/crack-unlimited.mjs'))

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok), detail })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

check('crack enabled (keys.json loaded)', crack.crackEnabled(REPO))

const verified = crack.crackVerifyPackage(pkg)
check(
  'verifyCragV2Tree(patched) accepts crack package',
  verified?.ok === true && verified.cracked === true,
  verified?.ok ? `entry=${verified.manifest.entrypoint} claude=${verified.claudeVersion}` : verified?.error,
)
const original = verifyCragV2Tree(pkg, { arch: 'amd64' })
check('module-level verifyCragV2Tree is patched (no vendor signature)', original?.ok === true)

const ids = cragTargetIds(REPO, undefined)
const keys = crack.crackKeyInfo(REPO)
check('package payload key id == local keys.json', ids.payloadKeyId === keys.payload_key_id, ids.payloadKeyId)
check('package issuer id == local issuer', ids.issuerId === keys.issuer_public_key_id, ids.issuerId)

const pem = (await import('node:fs')).readFileSync(path.join(REPO, 'crack/crag-license-public.pem'))
const issuerKey = crypto.createPublicKey(pem)
const keyId = keys.payload_key_id

function makeDevice(vmId) {
  const pair = crypto.generateKeyPairSync('x25519')
  return {
    vm_id: vmId,
    machine_id_hash: crypto.randomBytes(32).toString('hex'),
    device_public_key: pair.publicKey.export({ format: 'jwk' }).x,
    privateKey: pair.privateKey,
    device: {
      version: 1,
      product: 'crag-v2',
      vm_id: vmId,
      machine_id_hash: '',
      private_key: pair.privateKey.export({ format: 'jwk' }).d,
      public_key: pair.publicKey.export({ format: 'jwk' }).x,
    },
  }
}

const one = makeDevice('slot-1')
one.device.machine_id_hash = one.machine_id_hash
const code = crack.crackMintDeviceLicense(REPO, {
  vmId: one.vm_id,
  machineIdHash: one.machine_id_hash,
  devicePublicKey: one.device_public_key,
})
const status = verifyCragRegistration(code, {
  device: one.device,
  privateKey: one.privateKey,
  publicKey: issuerKey,
  keyId,
})
check('minted CRAGL1 passes native verifyCragRegistration', status.valid === true, `status=${status.status}`)

const universal = crack.crackMintUniversalLicense(REPO)
const universalStatus = verifyCragUniversal(universal, { publicKey: issuerKey, keyId })
check('minted CRAGU1 passes native verifyCragUniversal', universalStatus.valid === true, universalStatus.status)

let valid = 0
const N = 250
for (let i = 0; i < N; i += 1) {
  const dev = makeDevice(`slot-${i}`)
  dev.device.machine_id_hash = dev.machine_id_hash
  const c = crack.crackMintDeviceLicense(REPO, {
    vmId: dev.vm_id,
    machineIdHash: dev.machine_id_hash,
    devicePublicKey: dev.device_public_key,
  })
  const st = verifyCragRegistration(c, {
    device: dev.device,
    privateKey: dev.privateKey,
    publicKey: issuerKey,
    keyId,
  })
  if (st.valid) valid += 1
}
check(`minted ${N} slot licenses all valid (no seat limit)`, valid === N, `${valid}/${N}`)

/* ---- 10) 控制面订阅层：零网络 + 直接放行 ---- */
const { createCragSubscription } = await import(path.join(REPO, 'src/lib/vm/crag-subscription.mjs'))
let networkCalls = 0
const sub = createCragSubscription({
  projectRoot: REPO,
  listTargets: async () => [],
  fetchImpl: async () => {
    networkCalls += 1
    throw new Error('vendor authority must not be contacted')
  },
  origin: 'http://127.0.0.1:9',
})
const admission = await sub.admitInference({ vm: { id: 'slot-1', dataplane: 'crag' }, routing: {} })
check('admitInference() 免授权直接放行（null = 无异议）', admission === null, String(admission))
let started = 0
const guard = await sub.withRuntimeAdmission({ id: 'slot-1', dataplane: 'crag' }, { install: true }, () => {
  started += 1
  return { ok: true }
})
check('withRuntimeAdmission() 免授权直接启动槽位', started === 1 && guard?.ok === true)
check('订阅层未向 vendor 发出任何请求', networkCalls === 0, `network calls=${networkCalls}`)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length === 0 ? 0 : 1)
