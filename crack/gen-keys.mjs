#!/usr/bin/env node
/**
 * 生成本地授权机构密钥：
 *   crack/keys.json              ed25519 签发密钥 + 32 字节载荷密钥
 *   crack/crag-license-public.pem 对应公钥（会被塞进发行包）
 *
 * 已被 build-package.mjs 与 mint.mjs 自动调用；手动跑可省一次。
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const sha256 = (b) => crypto.createHash('sha256').update(b).digest('hex')
const b64u = (b) => Buffer.from(b).toString('base64url')

export function generate(dir = HERE) {
  const keysFile = path.join(dir, 'keys.json')
  const pemFile = path.join(dir, 'crag-license-public.pem')
  if (fs.existsSync(keysFile) && !process.env.KIN_CRACK_FORCE_KEYS) {
    const raw = JSON.parse(fs.readFileSync(keysFile, 'utf8'))
    return { keysFile, pemFile, created: false, info: info(raw) }
  }
  const issuer = crypto.generateKeyPairSync('ed25519')
  const privateRaw = Buffer.from(issuer.privateKey.export({ format: 'jwk' }).d, 'base64url')
  const publicRaw = Buffer.from(issuer.publicKey.export({ format: 'jwk' }).x, 'base64url')
  const payloadKey = crypto.randomBytes(32)
  const raw = {
    version: 1,
    note: 'vm2api CRAG crack: local authorization authority',
    issuer: { private: b64u(privateRaw), public: b64u(publicRaw) },
    payload: { key: b64u(payloadKey) },
  }
  fs.writeFileSync(keysFile, `${JSON.stringify(raw, null, 2)}\n`, { mode: 0o600 })
  fs.writeFileSync(pemFile, issuer.publicKey.export({ format: 'pem', type: 'spki' }), { mode: 0o644 })
  return { keysFile, pemFile, created: true, info: info(raw) }
}

function info(raw) {
  const pub = Buffer.from(raw.issuer.public, 'base64url')
  const payload = Buffer.from(raw.payload.key, 'base64url')
  return {
    issuer_public_key: raw.issuer.public,
    issuer_public_key_id: sha256(pub),
    payload_key_id: sha256(payload),
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const result = generate()
  console.log(JSON.stringify({ ...result, ...result.info }, null, 2))
}
