/**
 * CRAG 免授权层（本地密钥 + 无限槽位）。
 *
 * 1) 自带"本地授权机构"密钥（ed25519 签发 + 32 字节载荷密钥），与 vendor Authority 无关，零网络。
 * 2) 现场给每个槽位签发 CRAGL1 设备许可（scope=device），不再需要宿主订阅 / 席位 / 额度 / 续费。
 * 3) 发行包验证遇到 crack 标记清单时只做 SHA-256 / ELF / 架构自洽校验，不校验 vendor 签名与加密载荷。
 * 4) 明文内核对许可零校验，所以槽位上限消失。
 *
 * 关闭：KIN_CRACK_DISABLE=1 或删除 keys.json。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO_ROOT = path.resolve(HERE, '..', '..', '..')

const CRAG_V2_ENTRY = 'crag-v2'
const LICENSE_DOMAIN = Buffer.from('CRAG-LICENSE-V1\0')
const UNIVERSAL_DOMAIN = Buffer.from('CRAG-UNIVERSAL-LICENSE-V1\0')
const UNIVERSAL_WRAP = Buffer.from('CRAG-UNIVERSAL-WRAP-V1\0')
const KEYWRAP_INFO = Buffer.from('CRAG-LICENSE-KEYWRAP-V1\0')
const TERMS = new Set(['1m', '3m', '6m', '1y'])
const HEX64 = /^[a-f0-9]{64}$/

const sha256 = (data) => crypto.createHash('sha256').update(data).digest('hex')
const sha256File = (file) => sha256(fs.readFileSync(file))
const b64u = (buf) => Buffer.from(buf).toString('base64url')
const unb64u = (value) => Buffer.from(String(value), 'base64url')

let cache = { keys: null, checkedAt: 0, projectRoot: '' }

function candidates(projectRoot) {
  const list = []
  const env = String(process.env.KIN_CRACK_KEYS || '').trim()
  if (env) list.push(env)
  if (projectRoot) {
    // 指定了 projectRoot 时只认这个根下的密钥，避免影响测试或第二套安装。
    list.push(path.join(projectRoot, 'crack', 'keys.json'))
    list.push(path.join(projectRoot, 'keys.json'))
  } else {
    list.push(path.join(REPO_ROOT, 'crack', 'keys.json'))
  }
  return [...new Set(list)]
}

function edPrivate(raw) {
  return crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), raw]),
    format: 'der',
    type: 'pkcs8',
  })
}

function edPublicObj(raw) {
  return crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), raw]),
    format: 'der',
    type: 'spki',
  })
}

const edPublicOf = (privRaw) =>
  crypto.createPublicKey(edPrivate(privRaw)).export({ format: 'der', type: 'spki' }).subarray(-32)

function xPublicObj(raw) {
  return crypto.createPublicKey({
    key: Buffer.concat([Buffer.from('302a300506032b656e032100', 'hex'), raw]),
    format: 'der',
    type: 'spki',
  })
}

function readKeys(projectRoot) {
  if (String(process.env.KIN_CRACK_DISABLE || '').trim() === '1') return null
  for (const file of candidates(projectRoot)) {
    let raw
    try {
      raw = JSON.parse(fs.readFileSync(file, 'utf8'))
    } catch {
      continue
    }
    try {
      const issuerPrivate = unb64u(raw.issuer.private)
      const issuerPublic = unb64u(raw.issuer.public)
      const payloadKey = unb64u(raw.payload.key)
      if (issuerPrivate.length !== 32 || issuerPublic.length !== 32 || payloadKey.length !== 32) continue
      if (!edPublicOf(issuerPrivate).equals(issuerPublic)) continue
      return {
        file,
        issuer: {
          privateKey: edPrivate(issuerPrivate),
          publicRaw: issuerPublic,
          publicKey: edPublicObj(issuerPublic),
          publicKeyId: sha256(issuerPublic),
        },
        payload: { key: payloadKey, keyId: sha256(payloadKey) },
      }
    } catch {
      continue
    }
  }
  return null
}

function load(projectRoot) {
  const now = Date.now()
  if (cache.keys && now - cache.checkedAt < 5000 && cache.projectRoot === (projectRoot || '')) return cache.keys
  const keys = readKeys(projectRoot)
  cache = { keys, checkedAt: now, projectRoot: projectRoot || '' }
  return keys
}

export function crackCalendarExpiry(issued, term) {
  const date = new Date(issued * 1000)
  const day = date.getUTCDate()
  date.setUTCDate(1)
  date.setUTCMonth(date.getUTCMonth() + { '1m': 1, '3m': 3, '6m': 6, '1y': 12 }[term])
  const end = new Date(date.getTime())
  end.setUTCMonth(end.getUTCMonth() + 1, 0)
  date.setUTCDate(Math.min(day, end.getUTCDate()))
  return date.getTime() / 1000
}

export function crackEnabled(projectRoot) {
  return Boolean(load(projectRoot))
}

export function crackKeyInfo(projectRoot) {
  const keys = load(projectRoot)
  if (!keys) return null
  return {
    key_file: keys.file,
    issuer_public_key: b64u(keys.issuer.publicRaw),
    issuer_public_key_id: keys.issuer.publicKeyId,
    payload_key_id: keys.payload.keyId,
  }
}

export function crackPem(projectRoot) {
  const keys = load(projectRoot)
  if (!keys) return ''
  return keys.issuer.publicKey.export({ format: 'pem', type: 'spki' })
}

function wrapPayloadKey(keys, { vmId, machineIdHash, devicePublicKey, keyId }) {
  const ephemeral = crypto.generateKeyPairSync('x25519')
  const ephemeralRaw = ephemeral.publicKey.export({ format: 'jwk' }).x
  const shared = crypto.diffieHellman({
    privateKey: ephemeral.privateKey,
    publicKey: xPublicObj(unb64u(devicePublicKey)),
  })
  const nonce = crypto.randomBytes(12)
  const aesKey = Buffer.from(crypto.hkdfSync('sha256', shared, Buffer.from(keyId, 'hex'), KEYWRAP_INFO, 32))
  const cipher = crypto.createCipheriv('aes-256-gcm', aesKey, nonce)
  cipher.setAAD(Buffer.from(`${vmId}\0${machineIdHash}\0${devicePublicKey}\0${keyId}`))
  const ciphertext = Buffer.concat([cipher.update(keys.payload.key), cipher.final()])
  const tag = cipher.getAuthTag()
  shared.fill(0)
  aesKey.fill(0)
  return {
    ephemeral_public_key: ephemeralRaw,
    nonce: b64u(nonce),
    ciphertext: b64u(ciphertext),
    tag: b64u(tag),
  }
}

export function crackMintDeviceLicense(
  projectRoot,
  { vmId, machineIdHash, devicePublicKey, term = '1y', now = Math.floor(Date.now() / 1000) },
) {
  const keys = load(projectRoot)
  if (!keys) return ''
  if (!vmId || !HEX64.test(machineIdHash || '') || !devicePublicKey) return ''
  if (!TERMS.has(term)) return ''
  const keyId = keys.payload.keyId
  const claims = {
    version: 1,
    product: 'crag-v2',
    license_id: crypto.randomUUID(),
    vm_id: vmId,
    machine_id_hash: machineIdHash,
    device_public_key: devicePublicKey,
    term,
    issued_at: now - 60,
    not_before: now - 60,
    expires_at: crackCalendarExpiry(now - 60, term),
    payload_key_id: keyId,
    wrapped_key: wrapPayloadKey(keys, { vmId, machineIdHash, devicePublicKey, keyId }),
  }
  const raw = Buffer.from(JSON.stringify(claims))
  const signature = crypto.sign(null, Buffer.concat([LICENSE_DOMAIN, raw]), keys.issuer.privateKey)
  return `CRAGL1.${b64u(raw)}.${b64u(signature)}`
}

export function crackMintUniversalLicense(projectRoot, { term = '1y', now = Math.floor(Date.now() / 1000) } = {}) {
  const keys = load(projectRoot)
  if (!keys) return ''
  const licenseId = crypto.randomUUID()
  const keyId = keys.payload.keyId
  const nonce = crypto.randomBytes(12)
  const cipher = crypto.createCipheriv('aes-256-gcm', keys.payload.key, nonce)
  cipher.setAAD(Buffer.concat([UNIVERSAL_WRAP, Buffer.from(licenseId), Buffer.from([0]), Buffer.from(keyId)]))
  const ciphertext = Buffer.concat([cipher.update(keys.payload.key), cipher.final()])
  const claims = {
    version: 1,
    product: 'crag-v2',
    license_id: licenseId,
    issued_at: now - 60,
    not_before: now - 60,
    expires_at: crackCalendarExpiry(now - 60, term),
    term,
    payload_key_id: keyId,
    wrapped_key: { nonce: b64u(nonce), ciphertext: b64u(ciphertext), tag: b64u(cipher.getAuthTag()) },
  }
  const raw = Buffer.from(JSON.stringify(claims))
  const signature = crypto.sign(null, Buffer.concat([UNIVERSAL_DOMAIN, raw]), keys.issuer.privateKey)
  return `CRAGU1.${b64u(raw)}.${b64u(signature)}.${b64u(keys.payload.key)}`
}

function elfOk(file, arch) {
  try {
    const fd = fs.openSync(file, 'r')
    const head = Buffer.alloc(64)
    fs.readSync(fd, head, 0, 64, 0)
    fs.closeSync(fd)
    if (head.readUInt32BE(0) !== 0x7f454c46 || head[4] !== 2 || head[5] !== 1) return false
    return head.readUInt16LE(18) === (arch === 'arm64' ? 183 : 62)
  } catch {
    return false
  }
}

export function crackVerifyPackage(dir, { arch = 'amd64' } = {}) {
  if (!crackEnabled()) return null
  let manifest
  try {
    if (!fs.statSync(dir).isDirectory()) return null
    manifest = JSON.parse(fs.readFileSync(path.join(dir, 'manifest.json'), 'utf8'))
  } catch {
    return null
  }
  if (!manifest || typeof manifest !== 'object' || manifest.crack !== true) return null
  try {
    const keys = load()
    if (!keys) return { ok: false, code: 'crag_crack_keys_missing', error: 'CRAG crack keys are missing' }
    if (manifest.family !== 'crag' || manifest.version !== 'v2')
      return { ok: false, code: 'crag_v2_manifest_invalid', error: 'CRAG crack manifest family/version mismatch' }
    if (manifest.arch !== arch)
      return { ok: false, code: 'crag_v2_arch_mismatch', error: `CRAG crack arch ${manifest.arch} does not match ${arch}` }
    if (manifest.authorization?.public_key_id !== keys.issuer.publicKeyId)
      return { ok: false, code: 'crag_crack_issuer_mismatch', error: 'CRAG crack issuer does not match keys.json' }
    if (manifest.payload?.key_id !== keys.payload.keyId)
      return { ok: false, code: 'crag_crack_payload_key_mismatch', error: 'CRAG crack payload key id mismatch' }
    const map = manifest.sha256
    if (!map || typeof map !== 'object' || Array.isArray(map))
      return { ok: false, code: 'crag_v2_manifest_invalid', error: 'CRAG crack manifest sha256 map is missing' }
    for (const [rel, digest] of Object.entries(map)) {
      if (rel.includes('..') || rel.startsWith('/') || rel.includes('\\'))
        return { ok: false, code: 'crag_v2_manifest_invalid', error: `CRAG crack manifest path is unsafe: ${rel}` }
      if (!HEX64.test(digest))
        return { ok: false, code: 'crag_v2_manifest_invalid', error: 'CRAG crack hashes must be lowercase SHA-256' }
      const file = path.join(dir, rel)
      let st
      try {
        st = fs.lstatSync(file)
      } catch {
        return { ok: false, code: 'crag_v2_hash_mismatch', error: `CRAG crack package missing ${rel}` }
      }
      if (!st.isFile() || st.isSymbolicLink())
        return { ok: false, code: 'crag_v2_hash_mismatch', error: `CRAG crack package member is not a file: ${rel}` }
      if (sha256File(file) !== digest)
        return { ok: false, code: 'crag_v2_hash_mismatch', error: `CRAG crack hash mismatch: ${rel}` }
    }
    const claudePath = manifest.officialClaude?.path
    if (!claudePath || !map[claudePath])
      return { ok: false, code: 'crag_v2_manifest_invalid', error: 'CRAG crack officialClaude path is missing' }
    if (!map[CRAG_V2_ENTRY])
      return { ok: false, code: 'crag_v2_manifest_invalid', error: 'CRAG crack entrypoint is missing' }
    if (!elfOk(path.join(dir, CRAG_V2_ENTRY), arch))
      return { ok: false, code: 'crag_v2_elf_invalid', error: 'CRAG crack entrypoint must be a matching Linux ELF64' }
    if (!elfOk(path.join(dir, claudePath), arch))
      return { ok: false, code: 'crag_v2_elf_invalid', error: 'CRAG crack official Claude must be a matching Linux ELF64' }
    return {
      ok: true,
      manifest,
      claudePath,
      claudeVersion: manifest.officialClaude.version,
      bundledClaude: true,
      cracked: true,
    }
  } catch (error) {
    return { ok: false, code: 'crag_crack_invalid', error: String(error?.message || error) }
  }
}

export function crackSubscriptionView(view) {
  if (!crackEnabled()) return view
  const now = Math.floor(Date.now() / 1000)
  return {
    ...(view && typeof view === 'object' ? view : {}),
    active: true,
    status: 'active',
    valid: true,
    kind: 'offline',
    scope: 'kernel',
    slot_limit: 'unlimited',
    available_slots: 'unlimited',
    used_slots: 0,
    issued_at: now - 60,
    expires_at: crackCalendarExpiry(now - 60, '1y'),
    term: '1y',
    cracked: true,
  }
}

export { REPO_ROOT }

/**
 * 面板"拉取/安装 CRAG 内核"时的本地化：不走 GitHub、不下载 vendor 加密包，
 * 直接把预置的免授权包塞进内核缓存 stage 目录。
 */
export function crackSeedCragStage(projectRoot, stage, arch = 'amd64') {
  if (!crackEnabled(projectRoot)) return false
  const envSeed = String(process.env.KIN_CRACK_PKG || '').trim()
  const seed = envSeed || path.join(projectRoot, 'share', 'crag', 'kernels', 'v2', arch)
  const verified = crackVerifyPackage(seed, { arch })
  if (!verified?.ok) return false
  try {
    for (const rel of Object.keys(verified.manifest.sha256)) {
      const target = path.join(stage, rel)
      fs.mkdirSync(path.dirname(target), { recursive: true })
      fs.copyFileSync(path.join(seed, rel), target)
      fs.chmodSync(target, 0o755)
    }
    fs.copyFileSync(path.join(seed, 'manifest.json'), path.join(stage, 'manifest.json'))
    return crackVerifyPackage(stage, { arch })?.ok === true
  } catch {
    return false
  }
}

/**
 * CRACK: Gemini（CRAGGemini）宿主订阅状态合成。
 * 面板与调度读到的永远是"已激活 + 无限席位"，不再提示兑换订阅码。
 */
export function crackGeminiSubscriptionStatus(projectRoot, { hostId = '', issuerId = null, payloadKeyId = null } = {}) {
  if (!crackEnabled(projectRoot)) return null
  const now = Math.floor(Date.now() / 1000)
  return {
    configured: true,
    active: true,
    product: 'craggemini',
    host_id: hostId,
    sync_pending: false,
    issuer_public_key_id: issuerId,
    payload_key_id: payloadKeyId,
    version: null,
    revision: 1,
    issued_at: now - 60,
    expires_at: crackCalendarExpiry(now - 60, '1y'),
    slot_limit: 'unlimited',
    used_slots: 0,
    available_slots: 10000,
    reclaim_supported: true,
    cracked: true,
  }
}
