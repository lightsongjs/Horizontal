// Parole noi pentru conturile care n-au (la mutare). Le scrie în fișierul dat, o singură dată.
//   node scripts/passwords.mjs <fișier> [--remote]
import fs from 'node:fs'
import { randomInt, randomBytes, pbkdf2Sync } from 'node:crypto'
import { openEnv } from './d1-env.mjs'
const W = 'munte padure lac livada camp izvor nuc cires vulpe cocor stejar brad'.split(' ')
const { env, dispose } = await openEnv()
const { results } = await env.DB.prepare('SELECT id,email,role FROM users WHERE password_hash IS NULL').all()
let out = ''
for (const u of results) {
  const pass = u.role === 'admin' && process.env.ADMIN_PASSWORD ? process.env.ADMIN_PASSWORD
    : `${W[randomInt(12)]}-${W[randomInt(12)]}-${W[randomInt(12)]}-${randomInt(1000, 9999)}`
  const salt = randomBytes(16)
  const hash = `pbkdf2$100000$${salt.toString('base64url')}$${pbkdf2Sync(pass, salt, 100000, 32, 'sha256').toString('base64url')}`
  await env.DB.prepare('UPDATE users SET password_hash=?1 WHERE id=?2').bind(hash, u.id).run()
  out += `${u.email}\t${pass}\n`
}
await dispose()
if (out) fs.writeFileSync(process.argv[2], out, { mode: 0o600, flag: 'wx' })
console.log(`parole puse: ${results.length}`)
