/**
 * 容器内（Linux）端到端验证：模拟一个真实槽位，证明
 *   - 没有 vendor 许可的槽位会被自动签上一枚本地 CRAGL1 设备许可
 *   - 签发后 checkCragLicense 判定为 valid（scope=device）
 *   - 同一个 projectRoot 下连续 50 个槽位全部拿到许可（无限槽位）
 * 用法：node crack/e2e-in-container.mjs /work
 */
import crypto from 'node:crypto'
import fs from 'node:fs'
import path from 'node:path'

const projectRoot = path.resolve(process.argv[2] || '/work')
const repo = path.resolve(new URL('..', import.meta.url).pathname)

const { getCragLicense, checkCragLicense, cragLicenseDirectory } = await import(
  path.join(repo, 'src/lib/vm/crag-license.mjs')
)
const crack = await import(path.join(repo, 'src/lib/vm/crack-unlimited.mjs'))

const results = []
const check = (name, ok, detail = '') => {
  results.push({ name, ok: Boolean(ok) })
  console.log(`${ok ? 'PASS' : 'FAIL'}  ${name}${detail ? ` — ${detail}` : ''}`)
}

check('crack keys loaded', crack.crackEnabled(projectRoot), crack.crackKeyInfo(projectRoot)?.key_file || '')

function makeSlot(id) {
  const dir = path.join(projectRoot, 'vms', id)
  fs.mkdirSync(dir, { recursive: true, mode: 0o700 })
  const machineId = crypto.createHash('sha256').update(id).digest('hex').slice(0, 32)
  if (!fs.existsSync(path.join(dir, 'machine-id')))
    fs.writeFileSync(path.join(dir, 'machine-id'), `${machineId}\n`, { mode: 0o600 })
  return { id, status: 'running', runtime: 'docker', engine: 'crag-v2', dataplane: 'crag' }
}

const vm = makeSlot('crack0')
let first
try {
  first = checkCragLicense(projectRoot, vm)
} catch (error) {
  first = { ok: false, code: error?.code, message: error?.message }
  console.log('  error:', error?.stack?.split('\n').slice(0, 6).join('\n'))
}
check('checkCragLicense returns ok on an unlicensed slot', first?.ok === true, `code=${first?.code || ''}`)
const licenseFile = path.join(cragLicenseDirectory(projectRoot, vm), 'registration.code')
const minted = fs.existsSync(licenseFile) ? fs.readFileSync(licenseFile, 'utf8').trim() : ''
check('auto-minted license written to slot registration.code', minted.startsWith('CRAGL1.'), `${minted.length} bytes`)
const state = getCragLicense(projectRoot, vm)
check('license scope=device (no host subscription)', state?.license?.scope === 'device', `status=${state?.license?.status}`)
check('license valid', state?.license?.valid === true, `expires_at=${state?.license?.expires_at}`)

let ok = 0
const N = 50
for (let i = 1; i <= N; i += 1) {
  const slotVm = makeSlot(`crack${i}`)
  try {
    if (checkCragLicense(projectRoot, slotVm).ok) ok += 1
  } catch {}
}
check(`${N} slots each get their own license (no seat quota)`, ok === N, `${ok}/${N}`)

const failed = results.filter((r) => !r.ok)
console.log(`\n${results.length - failed.length}/${results.length} checks passed`)
process.exit(failed.length === 0 ? 0 : 1)
