// Intrarea serverului: aceleași adrese ca la Supabase, pe domeniul aplicației.
import { ApiError, dbError, json, type Env, type Row } from './core'
import { auth, identify } from './auth'
import { rest } from './rest'
import { storage } from './storage'
import { adminUsers } from './admin'
import { reminderAction } from './reminders'

export type { Env }
export async function handle(req: Request, env: Env): Promise<Response> {
  const url = new URL(req.url)
  const m = /^\/(rest|auth|storage|functions)\/v1\/(.+)$/.exec(url.pathname)
  try {
    if (!m) return json({ message: 'not found' }, 404)
    if (!env.JWT_SECRET || !env.SUPABASE_SERVICE_ROLE_KEY) throw new Error('lipsesc secretele serverului')
    const [, area, path] = m
    if (area === 'auth') return await auth(req, env, path, url)
    if (area === 'storage') return await storage(req, env, path, url)
    if (area === 'rest') return await rest(req, env, await identify(req, env), path, url)
    if (req.method !== 'POST') return json({ error: 'method not allowed' }, 405)
    const body = async () => ((await req.json().catch(() => null)) ?? {}) as Row
    if (path === 'reminder-action') { const r = await reminderAction(env, await body()); return json(r.body, r.status) }
    if (path === 'admin-users') return await adminUsers(env, await identify(req, env), await body())
    return json({ error: 'not found' }, 404)
  } catch (e) {
    const x = e instanceof ApiError ? e : dbError(e)
    return json({ code: x.code, message: x.message, details: null, hint: null }, x.status)
  }
}
