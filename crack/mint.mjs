#!/usr/bin/env node
/**
 * 手动签发工具（可选，正常运行不需要：槽位许可由 getCragLicense 自动签发）。
 *
 *   node crack/mint.mjs universal [--term 1y]       # 离线通用码 CRAGU1
 *   node crack/mint.mjs device --vm <id> [--term 1y] # 设备码 CRAGL1（自动读 vms/<id>/machine-id）
 *   node crack/mint.mjs keys                        # 只打印本地密钥指纹
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const REPO = path.resolve(HERE, '..')
const crack = await import(path.join(REPO, 'src/lib/vm/crack-unlimited.mjs'))

const argv = process.argv.slice(2)
const arg = (name, fallback = '') => {
  const i = argv.indexOf(`--${name}`)
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback
}
const mode = argv[0] || 'keys'
const term = arg('term', '1y')

if (mode === 'keys') {
  console.log(JSON.stringify(crack.crackKeyInfo(REPO), null, 2))
} else if (mode === 'universal') {
  console.log(crack.crackMintUniversalLicense(REPO, { term }))
} else if (mode === 'device') {
  const vmId = arg('vm')
  if (!vmId) throw new Error('用法: node crack/mint.mjs device --vm <slot-id> [--term 1y]')
  const machineIdFile = path.join(REPO, 'vms', vmId, 'machine-id')
  const machineId = fs.readFileSync(machineIdFile, 'utf8').trim().toLowerCase()
  if (!/^[a-f0-9]{32}$/.test(machineId)) throw new Error(`machine-id 不是 32 位 hex: ${machineIdFile}`)
  const pair = crypto.generateKeyPairSync('x25519')
  const code = crack.crackMintDeviceLicense(REPO, {
    vmId,
    machineIdHash: crypto.createHash('sha256').update(machineId).digest('hex'),
    devicePublicKey: pair.publicKey.export({ format: 'jwk' }).x,
    term,
  })
  console.log(code)
  console.error('注意：设备码与设备公钥绑定；自动签发走 getCragLicense，无需手工执行本命令。')
} else {
  console.error('未知模式，可用: keys | universal | device')
  process.exit(2)
}
