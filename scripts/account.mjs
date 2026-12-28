// Parolă nouă pentru un cont. node scripts/account.mjs <email> [--remote]
// Parola se arată o singură dată; în bază ajunge doar hash-ul.
import { randomBytes, pbkdf2Sync } from 'node:crypto'
import { openEnv } from './d1-env.mjs'
const email = process.argv[2]?.toLowerCase()
if (!email) { console.error('node scripts/account.mjs <email>'); process.exit(1) }
const pass = process.env.NEW_PASSWORD || randomBytes(9).toString('base64url')
const salt = randomBytes(16)
const hash = `pbkdf2$100000$${salt.toString('base64url')}$${pbkdf2Sync(pass, salt, 100000, 32, 'sha256').toString('base64url')}`
const { env, dispose } = await openEnv()
const r = await env.DB.prepare('UPDATE users SET password_hash=?1 WHERE email=?2 RETURNING id').bind(hash, email).all()
await dispose()
if (!r.results.length) { console.error('cont inexistent'); process.exit(1) }
if (!process.env.NEW_PASSWORD) console.log(`parola pentru ${email}: ${pass}`)
