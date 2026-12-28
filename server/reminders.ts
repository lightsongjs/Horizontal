// Mementourile, rulate în fiecare minut de workerul din cron/. Seriile de
// pinguri și marcarea „trimis" au aceleași reguli ca fosta send-reminders.
import { batch, rowsOf, type Env, type Row } from './core'
import { applyRules } from './issues'
import { nextInBucharest } from './time'
import { sendPush, type Sub } from './webpush'
import { mintToken, verifyToken } from '../supabase/functions/_shared/reminderToken.ts'
import { pingFreshMs, pings } from '../supabase/functions/_shared/pings.ts'

const BATCH = 200
const SNOOZE_MINUTES = 5

/** O serie de pinguri depășită trece singură la următoarea apariție. */
export async function rollSeries(env: Env, nowMs: number): Promise<number> {
  const now = new Date(nowMs).toISOString()
  const rows = await rowsOf(env.DB.prepare('SELECT * FROM issues WHERE ping_every IS NOT NULL AND rrule IS NOT NULL AND done=0 AND due_at<?1').bind(now))
  const stmts = rows.flatMap((i) => {
    const next = nextInBucharest(i.rrule, i.due_at, nowMs)
    if (!next) return []
    const remind = i.remind_at ? new Date(Date.parse(next) - (Date.parse(i.due_at) - Date.parse(i.remind_at))).toISOString() : null
    const set = applyRules(i, { due_at: next, remind_at: remind }, nowMs)
    return [env.DB.prepare('UPDATE issues SET due_at=?1, remind_at=?2, reminder_sent_at=?3 WHERE id=?4 AND due_at=?5 AND done=0')
      .bind(next, remind, 'reminder_sent_at' in set ? set.reminder_sent_at : null, i.id, i.due_at)]
  })
  await batch(env.DB, stmts)
  return stmts.length
}

async function claim(env: Env, nowMs: number): Promise<Row[]> {
  const now = new Date(nowMs).toISOString()
  // Revendicare atomică: două rulări suprapuse nu trimit același memento de două ori.
  const due = await rowsOf(env.DB.prepare(`UPDATE issues SET reminder_sent_at=?1 WHERE id IN (SELECT id FROM issues WHERE remind_at IS NOT NULL AND remind_at<=?1
    AND reminder_sent_at IS NULL AND ping_every IS NULL AND done=0 ORDER BY remind_at LIMIT ${BATCH}) AND reminder_sent_at IS NULL RETURNING *`).bind(now))
  const series = await rowsOf(env.DB.prepare(`SELECT * FROM issues WHERE ping_every IS NOT NULL AND remind_at IS NOT NULL AND due_at IS NOT NULL AND remind_at<=?1 AND done=0 ORDER BY remind_at LIMIT ${BATCH}`).bind(now))
  for (const r of series) {
    const { current } = pings(Date.parse(r.remind_at), r.ping_every, Date.parse(r.due_at), nowMs)
    if (current === null || nowMs - current > pingFreshMs(r.ping_every)) continue
    if (r.reminder_sent_at && Date.parse(r.reminder_sent_at) >= current) continue
    const at = new Date(current).toISOString()
    due.push(...await rowsOf(env.DB.prepare('UPDATE issues SET reminder_sent_at=?1 WHERE id=?2 AND (reminder_sent_at IS NULL OR reminder_sent_at<?1) RETURNING *').bind(at, r.id)))
  }
  return due
}

export async function sendReminders(env: Env, nowMs: number, send = sendPush): Promise<{ reminders: number; sent: number }> {
  if (!env.VAPID_PUBLIC_KEY || !env.VAPID_PRIVATE_KEY || !env.VAPID_SUBJECT) throw new Error('lipsesc cheile VAPID')
  const vapid = { publicKey: env.VAPID_PUBLIC_KEY, privateKey: env.VAPID_PRIVATE_KEY, subject: env.VAPID_SUBJECT }
  const issues = await claim(env, nowMs)
  if (!issues.length) return { reminders: 0, sent: 0 }
  const [projects, subs, members] = await batch(env.DB, [
    env.DB.prepare('SELECT id,name FROM projects'),
    env.DB.prepare('SELECT s.*,u.role FROM push_subscriptions s JOIN users u ON u.id=s.user_id'),
    env.DB.prepare('SELECT * FROM project_members'),
  ])
  let sent = 0
  const dead: string[] = []
  const jobs = issues.flatMap((i) => subs
    // Adminul primește tot; un membru, doar proiectele lui — iar Notițele, doar cu drept.
    .filter((s) => s.role === 'admin' || members.some((m) => m.user_id === s.user_id && m.project_id === i.project_id && (i.wave !== 0 || m.can_see_notes === 1)))
    .map((s) => ({ i, s })))
  for (const { i, s } of jobs) {
    const payload = JSON.stringify({
      id: i.id, title: i.title, dueAt: i.due_at, allDay: i.all_day === 1, projectName: projects.find((p) => p.id === i.project_id)?.name ?? '',
      ...(i.ping_every ? { series: true } : {}),
      ...(env.REMINDER_ACTION_SECRET ? { actionToken: await mintToken(env.REMINDER_ACTION_SECRET, i.id, nowMs), actionUrl: `${env.SUPABASE_URL}/functions/v1/reminder-action` } : {}),
    })
    try {
      const status = await send(vapid, s as unknown as Sub, payload, i.ping_every
        ? { ttl: Math.min(i.ping_every * 60, 3600), topic: `hz-${i.id}`.replace(/[^A-Za-z0-9_-]/g, '_').slice(0, 32) } : { ttl: 3600 })
      if (status === 404 || status === 410) dead.push(s.endpoint)
      else if (status >= 400) console.error(`push refuzat (${status}) pentru ${i.id}`)
      else sent++
    } catch (e) { console.error(`push eșuat pentru ${i.id}: ${String(e)}`) }
  }
  if (dead.length) await rowsOf(env.DB.prepare('DELETE FROM push_subscriptions WHERE endpoint IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(dead)))
  return { reminders: issues.length, sent }
}

/** „Gata" / „Mai târziu" din notificare, cu aplicația închisă: tokenul din push e dovada. */
export async function reminderAction(env: Env, b: Row): Promise<{ status: number; body: Row }> {
  const { id, action, token } = b
  if (!env.REMINDER_ACTION_SECRET) return { status: 500, body: { error: 'REMINDER_ACTION_SECRET missing' } }
  if (typeof id !== 'string' || typeof token !== 'string' || (action !== 'done' && action !== 'snooze')) return { status: 400, body: { error: 'invalid request' } }
  if (!(await verifyToken(env.REMINDER_ACTION_SECRET, id, token, Date.now())).ok) return { status: 401, body: { error: 'unauthorized' } }
  // O serie se oprește doar din aplicație.
  const [i] = await rowsOf(env.DB.prepare('SELECT * FROM issues WHERE id=?1 AND ping_every IS NULL').bind(id))
  if (i) {
    const base = i.snoozed_from ?? i.remind_at
    const patch: Row = action === 'done' ? { done: 1 } : { remind_at: new Date(Date.now() + SNOOZE_MINUTES * 60_000).toISOString(), ...(base ? { snoozed_from: base } : {}) }
    const set = applyRules(i, patch, Date.now())
    const cols = Object.keys(set)
    if (cols.length) await rowsOf(env.DB.prepare(`UPDATE issues SET ${cols.map((c) => `${c}=?`).join(',')} WHERE id=? AND done=? AND due_at IS ?`).bind(...cols.map((c) => set[c]), id, i.done, i.due_at))
  }
  return { status: 200, body: { ok: true, action } }
}
