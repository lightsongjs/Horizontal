// Conturile, din ecranul de administrare (fosta funcție `admin-users`).
import { batch, dbError, json, nowIso, rowsOf, type Env, type Row, type Who } from './core'
import { hashPassword } from './auth'

const bad = (error: string, status = 400) => json({ error }, status)
const validAccess = (a: unknown): a is Row[] => Array.isArray(a) && a.every((x) => x && typeof x.project_id === 'string' && (x.role === 'read' || x.role === 'write'))
const memberInsert = (env: Env, uid: string, access: Row[]) => access.map((a) =>
  env.DB.prepare('INSERT INTO project_members (user_id,project_id,role,can_see_notes) VALUES (?1,?2,?3,?4)').bind(uid, a.project_id, a.role, a.notes === true ? 1 : 0))
const nameUpsert = (env: Env, uid: string, name: string) => env.DB.prepare(`INSERT INTO assignees (id,name,user_id) VALUES (?1,?2,?3)
  ON CONFLICT(user_id) WHERE user_id IS NOT NULL DO UPDATE SET name=excluded.name`).bind(crypto.randomUUID(), name, uid)

export async function adminUsers(env: Env, who: Who, b: Row): Promise<Response> {
  if (!who.all) return bad('forbidden', 403)
  const p = (b.payload ?? {}) as Row
  const uid = String(p.user_id ?? '')
  try {
    switch (b.action) {
      case 'list_users': {
        const [users, members, named] = await batch(env.DB, [
          env.DB.prepare('SELECT id,email,role FROM users ORDER BY created_at DESC'),
          env.DB.prepare('SELECT * FROM project_members'),
          env.DB.prepare('SELECT user_id,name FROM assignees WHERE user_id IS NOT NULL'),
        ])
        return json({ users: users.map((u) => ({
          id: u.id, email: u.email, name: named.find((a) => a.user_id === u.id)?.name ?? null, admin: u.role === 'admin',
          access: members.filter((m) => m.user_id === u.id).map((m) => ({ project_id: m.project_id, role: m.role, notes: m.can_see_notes === 1 })),
        })) })
      }
      case 'create_user': {
        const access = p.access ?? []
        const email = String(p.email ?? '').trim().toLowerCase()
        if (!validAccess(access)) return bad('invalid role (must be read or write)')
        if (!/^\S+@\S+$/.test(email)) return bad('Email invalid.')
        const id = crypto.randomUUID()
        const hash = await hashPassword(String(p.password ?? ''))
        try {
          await batch(env.DB, [
            env.DB.prepare('INSERT INTO users (id,email,password_hash,created_at) VALUES (?1,?2,?3,?4)').bind(id, email, hash, nowIso()),
            ...(p.name ? [nameUpsert(env, id, String(p.name))] : []), ...memberInsert(env, id, access),
          ])
        } catch (e) { if (dbError(e).code === '23505') return bad('Există deja un cont cu emailul ăsta.'); throw e }
        return json({ id })
      }
      case 'set_access': {
        const access = p.access ?? []
        if (!validAccess(access)) return bad('invalid role (must be read or write)')
        await batch(env.DB, [env.DB.prepare('DELETE FROM project_members WHERE user_id=?1').bind(uid), ...memberInsert(env, uid, access)])
        return json({ ok: true })
      }
      case 'set_name': {
        if (p.name) { await rowsOf(nameUpsert(env, uid, String(p.name))); return json({ ok: true }) }
        const [has] = await rowsOf(env.DB.prepare('SELECT 1 AS x FROM assignees WHERE user_id=?1').bind(uid))
        return has ? bad('Numele nu poate fi sters. Scrie altul.') : json({ ok: true })
      }
      case 'reset_password': {
        // O parolă nouă închide toate sesiunile vechi.
        await batch(env.DB, [
          env.DB.prepare('UPDATE users SET password_hash=?1 WHERE id=?2').bind(await hashPassword(String(p.password ?? '')), uid),
          env.DB.prepare('DELETE FROM sessions WHERE user_id=?1').bind(uid),
        ])
        return json({ ok: true })
      }
      case 'delete_user':
        if (uid === who.uid) return bad('Nu-ti poti sterge propriul cont.')
        await rowsOf(env.DB.prepare('DELETE FROM users WHERE id=?1').bind(uid))
        return json({ ok: true })
      default: return bad('unknown action')
    }
  } catch (e) { const x = dbError(e); return bad(x.message, x.status) }
}
