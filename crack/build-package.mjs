#!/usr/bin/env node
/**
 * 组装"免授权 CRAG 发行包"：
 *   crag-v2            <- 明文内核 kin-kernel-crag（没有任何许可校验）
 *   claude-code-X/claude <- 官方 Claude Code（来自已下载的签名包）
 *   crag-license-public.pem <- 本地授权机构公钥
 *   crag-v2.payload.enc     <- 占位（明文内核不用）
 *   manifest.json           <- crack:true + 完整 SHA-256 清单
 *
 * 用法：
 *   node crack/build-package.mjs \
 *     --kernel ../pkgs/kin-kernel-crag \
 *     --claude ../pkgs/pkg/claude-code-2.1.321/claude \
 *     --out share/crag/kernels/v2/amd64
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import { generate } from './gen-keys.mjs'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex')
const sha256File = (f) => sha256(fs.readFileSync(f))
const b64u = (b) => Buffer.from(b).toString('base64url')

function arg(name, fallback = '') {
  const i = process.argv.indexOf(`--${name}`)
  return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback
}

function elfCheck(file, arch = 'amd64') {
  const fd = fs.openSync(file, 'r')
  const head = Buffer.alloc(64)
  fs.readSync(fd, head, 0, 64, 0)
  fs.closeSync(fd)
  if (head.readUInt32BE(0) !== 0x7f454c46 || head[4] !== 2 || head[5] !== 1)
    throw new Error(`not a Linux ELF64: ${file}`)
  const machine = head.readUInt16LE(18)
  if (machine !== (arch === 'arm64' ? 183 : 62)) throw new Error(`ELF arch mismatch: ${file}`)
  return true
}

export function buildPackage({
  kernel,
  claude,
  out = path.join(REPO, 'share', 'crag', 'kernels', 'v2', 'amd64'),
  version = 'crack-5.0.0',
  arch = 'amd64',
} = {}) {
  const keys = generate(HERE)
  const keysRaw = JSON.parse(fs.readFileSync(keys.keysFile, 'utf8'))
  const issuerPublic = Buffer.from(keysRaw.issuer.public, 'base64url')
  const payloadKey = Buffer.from(keysRaw.payload.key, 'base64url')
  const issuerPrivate = crypto.createPrivateKey({
    key: Buffer.concat([Buffer.from('302e020100300506032b657004220420', 'hex'), Buffer.from(keysRaw.issuer.private, 'base64url')]),
    format: 'der',
    type: 'pkcs8',
  })
  if (!kernel || !fs.existsSync(kernel)) throw new Error(`plaintext kernel not found: ${kernel}`)
  if (!claude || !fs.existsSync(claude)) throw new Error(`official claude not found: ${claude}`)
  elfCheck(kernel, arch)
  elfCheck(claude, arch)

  const claudeVersion = '2.1.321'
  const claudeRel = `claude-code-${claudeVersion}/claude`
  const pem = fs.readFileSync(keys.pemFile, 'utf8')
  const keyId = sha256(payloadKey)

  const decoy = Buffer.concat([
    Buffer.from('CRAGV2E1', 'ascii'),
    crypto.randomBytes(28),
    crypto.randomBytes(64),
  ])

  fs.rmSync(out, { recursive: true, force: true })
  fs.mkdirSync(path.join(out, path.dirname(claudeRel)), { recursive: true })
  fs.copyFileSync(kernel, path.join(out, 'crag-v2'))
  fs.chmodSync(path.join(out, 'crag-v2'), 0o755)
  fs.copyFileSync(claude, path.join(out, claudeRel))
  fs.chmodSync(path.join(out, claudeRel), 0o755)
  fs.writeFileSync(path.join(out, 'crag-license-public.pem'), pem, { mode: 0o644 })
  fs.writeFileSync(path.join(out, 'crag-v2.payload.enc'), decoy, { mode: 0o644 })

  const map = {
    'crag-v2': sha256File(path.join(out, 'crag-v2')),
    'crag-v2.payload.enc': sha256File(path.join(out, 'crag-v2.payload.enc')),
    'crag-license-public.pem': sha256File(path.join(out, 'crag-license-public.pem')),
    [claudeRel]: sha256File(path.join(out, claudeRel)),
  }

  const sign = (domain, value) =>
    b64u(crypto.sign(null, Buffer.concat([Buffer.from(domain), Buffer.from(JSON.stringify(value))]), issuerPrivate))

  const payloadClaim = {
    product: 'crag-v2',
    format: 'CRAGV2E1',
    algorithm: 'aes-256-gcm',
    key_id: keyId,
    plaintext_sha256: map['crag-v2'],
    ciphertext_sha256: map['crag-v2.payload.enc'],
  }
  const officialClaim = {
    product: 'crag-v2',
    arch,
    version: claudeVersion,
    path: claudeRel,
    sha256: map[claudeRel],
  }

  const manifest = {
    family: 'crag',
    version: 'v2',
    crack: true,
    kernel_generation: 5,
    software_version: version,
    arch,
    runtime: 'native',
    entrypoint: 'crag-v2',
    encrypted: false,
    authorization: {
      scheme: 'ed25519-x25519-v1',
      product: 'crag-v2',
      public_key: b64u(issuerPublic),
      public_key_id: sha256(issuerPublic),
    },
    payload: {
      path: 'crag-v2.payload.enc',
      format: 'CRAGV2E1',
      algorithm: 'aes-256-gcm',
      key_id: keyId,
      plaintext_sha256: map['crag-v2'],
      ciphertext_sha256: map['crag-v2.payload.enc'],
      signature: sign('CRAG-PAYLOAD-V1\0', payloadClaim),
    },
    target: 'x86_64-unknown-linux-gnu',
    build_environment: { mode: 'host' },
    officialClaude: {
      version: claudeVersion,
      bundled: true,
      path: claudeRel,
      sha256: map[claudeRel],
      signature: sign('CRAG-OFFICIAL-CLAUDE-V1\0', officialClaim),
    },
    capabilities: [
      'official',
      'official_full',
      'zero',
      'custom',
      'cancel',
      'telemetry',
      'unix_socket_envelope',
      'per_vm_license',
      'native_agent_sessions_v1',
      'count_tokens_v1',
      'provider_result_v2',
    ],
    sha256: map,
  }
  fs.writeFileSync(path.join(out, 'manifest.json'), `${JSON.stringify(manifest, null, 2)}\n`, { mode: 0o644 })
  return { out, manifest, keys: keys.info }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const kernel = arg('kernel', path.resolve(REPO, '..', 'pkgs', 'kin-kernel-crag'))
  const claude = arg('claude', path.resolve(REPO, '..', 'pkgs', 'pkg', 'claude-code-2.1.321', 'claude'))
  const out = path.resolve(REPO, arg('out', 'share/crag/kernels/v2/amd64'))
  const result = buildPackage({ kernel, claude, out, version: arg('version', 'crack-5.0.0'), arch: arg('arch', 'amd64') })
  console.log(
    JSON.stringify({ out: result.out, entry: 'crag-v2 (plaintext kernel)', keys: result.keys, ok: true }, null, 2),
  )
}
