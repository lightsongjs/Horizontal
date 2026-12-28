// Logarea proprie, cu răspunsurile pe care le așteaptă supabase-js și Android-ul.
// Access token: JWT HS256, o oră. Refresh token: aleator, în bază doar SHA-256.
// Refresh token-ul NU se rotește: telefonul offline și mai multe file îl folosesc
// în paralel, iar o rotație pierdută pe drum ar deloga omul.
import { ApiError, batch, json, nowIso, rowsOf, SERVICE, type Env, type Row, type Who } from './core'

const enc = new TextEncoder()
const ACCESS_S = 3600
const SESSION_MS = 90 * 86_400_000
const WINDOW_MS = 15 * 60_000
const PBKDF2_ITER = 100_000 // plafonul din Workers

export const b64u = (b: ArrayBuffer | Uint8Array): string => {
  let s = ''
  for (const x of b instanceof Uint8Array ? b : new Uint8Array(b)) s += String.fromCharCode(x)
  return btoa(s).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '')
}
export const unb64u = (s: string): Uint8Array<ArrayBuffer> => Uint8Array.from(atob(s.replace(/-/g, '+').replace(/_/g, '/')), (c) => c.charCodeAt(0))
export function same(a: string, b: string): boolean {
  if (a.length !== b.length) return false
  let d = 0
  for (let i = 0; i < a.length; i++) d |= a.charCodeAt(i) ^ b.charCodeAt(i)
  return d === 0
}
export async function hmac(secret: string, msg: string): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(secret), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign'])
  return b64u(await crypto.subtle.sign('HMAC', k, enc.encode(msg)))
}
const random = (n: number) => crypto.getRandomValues(new Uint8Array(n))
const sha = async (s: string) => b64u(await crypto.subtle.digest('SHA-256', enc.encode(s)))
const inMs = (ms: number) => new Date(Date.now() + ms).toISOString()

async function derive(password: string, salt: Uint8Array<ArrayBuffer>, iterations: number): Promise<string> {
  const k = await crypto.subtle.importKey('raw', enc.encode(password), 'PBKDF2', false, ['deriveBits'])
  return b64u(await crypto.subtle.deriveBits({ name: 'PBKDF2', hash: 'SHA-256', salt, iterations }, k, 256))
}
export async function hashPassword(password: string): Promise<string> {
  if (password.length < 8) throw new ApiError('weak_password', 'Parola trebuie să aibă cel puțin 8 caractere.')
  const salt = random(16)
  return `pbkdf2$${PBKDF2_ITER}$${b64u(salt)}$${await derive(password, salt, PBKDF2_ITER)}`
}
async function checkPassword(password: string, stored: string | null): Promise<boolean> {
  // Și pentru un cont inexistent se face calculul: durata nu spune dacă emailul există.
  const [, it, salt, hash] = (stored ?? `pbkdf2$${PBKDF2_ITER}$${b64u(new Uint8Array(16))}$x`).split('$')
  return same(await derive(password, unb64u(salt), Number(it)), hash)
}

async function signJwt(env: Env, claims: Row): Promise<string> {
  const head = `${b64u(enc.encode('{"alg":"HS256","typ":"JWT"}'))}.${b64u(enc.encode(JSON.stringify(claims)))}`
  return `${head}.${await hmac(env.JWT_SECRET, head)}`
}
async function readJwt(env: Env, token: string): Promise<Row | null> {
  const [h, p, s, extra] = token.split('.')
  if (!h || !p || !s || extra !== undefined || !same(await hmac(env.JWT_SECRET, `${h}.${p}`), s)) return null
  try {
    const c = JSON.parse(new TextDecoder().decode(unb64u(p))) as Row
    return c.use === 'access' && typeof c.exp === 'number' && c.exp * 1000 > Date.now() ? c : null
  } catch { return null }
}
const bearer = (req: Request) => /^Bearer (.+)$/i.exec(req.headers.get('Authorization') ?? '')?.[1] ?? ''

/** Cine face cererea. Rolul și accesul se citesc din bază, nu din token: o retragere e imediată. */
export async function identify(req: Request, env: Env): Promise<Who> {
  const expired = () => new ApiError('PGRST301', 'JWT expired or invalid', 401)
  const token = bearer(req)
  if (!token) throw expired()
  if (same(token, env.SUPABASE_SERVICE_ROLE_KEY)) return SERVICE
  const c = await readJwt(env, token)
  if (!c) throw expired()
  const [[u], members] = await batch(env.DB, [
    env.DB.prepare('SELECT u.id,u.email,u.role FROM users u JOIN sessions s ON s.user_id=u.id WHERE u.id=?1 AND s.token_hash=?2').bind(c.sub, c.sid),
    env.DB.prepare('SELECT project_id,role,can_see_notes FROM project_members WHERE user_id=?1').bind(c.sub),
  ])
  if (!u) throw expired()
  const admin = u.role === 'admin'
  return {
    service: false, uid: u.id, email: u.email, admin, all: admin,
    members: new Map(members.map((m) => [m.project_id, { role: m.role, notes: m.can_see_notes === 1 }])),
  }
}

const userJson = (u: Row) => ({
  id: u.id, aud: 'authenticated', role: 'authenticated', email: u.email, created_at: u.created_at,
  app_metadata: { provider: 'email', ...(u.role ? { role: u.role } : {}) }, user_metadata: {}, identities: [],
})
async function session(env: Env, u: Row, refresh: string): Promise<Response> {
  const now = Math.floor(Date.now() / 1000)
  const user = userJson(u)
  const access_token = await signJwt(env, {
    sub: u.id, sid: await sha(refresh), use: 'access', aud: 'authenticated', role: 'authenticated', email: u.email,
    app_metadata: user.app_metadata, iat: now, exp: now + ACCESS_S,
  })
  return json({ access_token, token_type: 'bearer', expires_in: ACCESS_S, expires_at: now + ACCESS_S, refresh_token: refresh, user })
}
const fail = (status: number, code: string, msg: string) => json({ code: status, error_code: code, msg }, status)
const wrong = () => fail(400, 'invalid_credentials', 'Invalid login credentials')

async function login(req: Request, env: Env, b: Row): Promise<Response> {
  const email = String(b.email ?? '').trim().toLowerCase()
  const pass = String(b.password ?? '')
  if (!email || !pass || pass.length > 1000) return wrong()
  const keys = [await sha(`${email}|${req.headers.get('CF-Connecting-IP') ?? 'local'}`), await sha(email)]
  const now = nowIso()
  // Încercarea se numără ÎNAINTE de verificare: cererile paralele nu trec pe sub limită.
  const [[mine], [total]] = await batch(env.DB, keys.map((k) => env.DB.prepare(`INSERT INTO login_attempts (key,fails,reset_at) VALUES (?1,1,?2)
    ON CONFLICT(key) DO UPDATE SET fails=CASE WHEN reset_at<?3 THEN 1 ELSE fails+1 END, reset_at=CASE WHEN reset_at<?3 THEN ?2 ELSE reset_at END
    RETURNING fails`).bind(k, inMs(WINDOW_MS), now)))
  if (mine.fails > 5 || total.fails > 50) return fail(429, 'over_request_rate_limit', 'Prea multe încercări. Așteaptă 15 minute.')
  const [u] = await rowsOf(env.DB.prepare('SELECT * FROM users WHERE email=?1').bind(email))
  if (!(await checkPassword(pass, u?.password_hash ?? null)) || !u) return wrong()
  const refresh = b64u(random(32))
  await batch(env.DB, [
    env.DB.prepare('DELETE FROM login_attempts WHERE key=?1 OR reset_at<?2').bind(keys[0], now),
    env.DB.prepare('DELETE FROM sessions WHERE expires_at<?1').bind(now),
    env.DB.prepare('INSERT INTO sessions (token_hash,user_id,created_at,expires_at) VALUES (?1,?2,?3,?4)').bind(await sha(refresh), u.id, now, inMs(SESSION_MS)),
  ])
  return session(env, u, refresh)
}

async function refreshSession(env: Env, b: Row): Promise<Response> {
  const refresh = String(b.refresh_token ?? '')
  const hash = await sha(refresh)
  const [u] = await rowsOf(env.DB.prepare('SELECT u.* FROM sessions s JOIN users u ON u.id=s.user_id WHERE s.token_hash=?1 AND s.expires_at>?2').bind(hash, nowIso()))
  if (!u) return fail(400, 'refresh_token_not_found', 'Invalid Refresh Token: Refresh Token Not Found')
  await rowsOf(env.DB.prepare('UPDATE sessions SET expires_at=?1 WHERE token_hash=?2').bind(inMs(SESSION_MS), hash))
  return session(env, u, refresh)
}

export async function auth(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  if (path === 'token' && req.method === 'POST') {
    const b = ((await req.json().catch(() => null)) ?? {}) as Row
    const grant = url.searchParams.get('grant_type')
    if (grant === 'password') return login(req, env, b)
    if (grant === 'refresh_token') return refreshSession(env, b)
    return fail(400, 'validation_failed', 'unsupported grant_type')
  }
  if (path === 'logout' && req.method === 'POST') {
    const c = await readJwt(env, bearer(req))
    if (c) {
      // supabase-js cere implicit `global`; `local` = doar dispozitivul ăsta.
      await rowsOf(url.searchParams.get('scope') === 'local'
        ? env.DB.prepare('DELETE FROM sessions WHERE token_hash=?1').bind(c.sid)
        : env.DB.prepare('DELETE FROM sessions WHERE user_id=?1').bind(c.sub))
    }
    return new Response(null, { status: 204 })
  }
  if (path === 'user' && req.method === 'GET') {
    const who = await identify(req, env)
    const [u] = await rowsOf(env.DB.prepare('SELECT * FROM users WHERE id=?1').bind(who.uid))
    return u ? json(userJson(u)) : fail(401, 'session_not_found', 'no user')
  }
  return fail(404, 'not_found', 'not found')
}
