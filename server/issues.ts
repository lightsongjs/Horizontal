// Fostele triggere de pe `issues`: saltul recurenței, resetarea mementoului
// trimis și coșul. Orice drum care schimbă un tichet trece pe aici.
import { batch, nowIso, rowsOf, type Env, type Row, type Who } from './core'
import { fromDb, table, toDb } from './schema'
import { nextInBucharest } from './time'

/** Câmpurile care pot declanșa o regulă; restul se scriu direct. */
export const HOT = ['done', 'remind_at', 'reminder_sent_at']

/** Rândul vechi (din bază) + patch (tot în forma bazei) → ce se scrie de fapt. */
export function applyRules(old: Row, patch: Row, nowMs: number): Row {
  const n: Row = { ...old, ...patch }
  if (n.remind_at !== old.remind_at) n.reminder_sent_at = null
  if (n.done === 1 && old.done === 0 && n.rrule && n.due_at) {
    const next = nextInBucharest(n.rrule, n.due_at, nowMs)
    if (next) {
      // Amânarea e provizorie: decalajul se ia de la mementoul dinainte de ea.
      const delta = n.remind_at ? Date.parse(n.due_at) - Date.parse(n.snoozed_from ?? n.remind_at) : null
      n.due_at = next
      n.remind_at = delta === null ? null : new Date(Date.parse(next) - delta).toISOString()
      n.snoozed_from = null
      n.reminder_sent_at = null
      n.done = 0
    }
  }
  const now = new Date(nowMs).toISOString()
  if (n.rrule && n.remind_at && n.remind_at !== old.remind_at && n.remind_at <= now && !n.reminder_sent_at) n.reminder_sent_at = now
  const out: Row = {}
  for (const k of new Set([...Object.keys(patch), 'done', 'due_at', 'remind_at', 'snoozed_from', 'reminder_sent_at'])) {
    if (n[k] !== old[k]) out[k] = n[k]
  }
  return out
}

/** Instrucțiunile care pun tichetele în coș și le șterg. */
export async function trashStatements(env: Env, who: Who, ids: string[]): Promise<D1PreparedStatement[]> {
  if (!ids.length) return []
  const list = JSON.stringify(ids)
  const inIds = 'IN (SELECT value FROM json_each(?1))'
  const pick = (sql: string) => env.DB.prepare(sql).bind(list)
  const [issues, deps, obstacles, events, atts, seen] = await batch(env.DB, [
    pick(`SELECT * FROM issues WHERE id ${inIds}`),
    pick(`SELECT * FROM dependencies WHERE issue_id ${inIds} OR depends_on_id ${inIds}`),
    pick(`SELECT * FROM obstacle_issues WHERE issue_id ${inIds}`),
    pick(`SELECT * FROM issue_events WHERE issue_id ${inIds} ORDER BY created_at`),
    pick(`SELECT * FROM attachments WHERE issue_id ${inIds} ORDER BY created_at`),
    pick(`SELECT * FROM issue_seen WHERE issue_id ${inIds}`),
  ])
  const at = nowIso()
  const rows = issues.map((i) => {
    const mine = (from: Row[], t: string) => from.filter((r) => r.issue_id === i.id).map((r) => fromDb(table(t), r))
    const files = mine(atts, 'attachments')
    return {
      id: crypto.randomUUID(), issue_id: i.id, project_id: i.project_id, title: i.title, deleted_at: at, deleted_by: who.uid,
      issue: fromDb(table('issues'), i),
      deps: deps.filter((d) => d.issue_id === i.id || d.depends_on_id === i.id),
      obstacles: obstacles.filter((o) => o.issue_id === i.id).map((o) => o.obstacle_id),
      events: mine(events, 'issue_events'), attachments: files, seen: mine(seen, 'issue_seen'), paths: files.map((f) => f.path),
    }
  })
  return [...insertJson(env.DB, 'issues_trash', rows), pick(`DELETE FROM issues WHERE id ${inIds}`)]
}

/** Toate numerele deja folosite într-un proiect: tichete, coș și podeaua de la mutare. */
export async function usedIds(env: Env, projectId: string): Promise<string[]> {
  const rows = await rowsOf(env.DB.prepare(`SELECT id FROM issues WHERE project_id=?1 UNION SELECT issue_id FROM issues_trash WHERE project_id=?1
    UNION SELECT prefix||'-'||last_number FROM projects WHERE id=?1 AND last_number>0`).bind(projectId ?? null))
  return rows.map((r) => r.id)
}
export async function nextNumber(env: Env, projectId: string, prefix: string): Promise<string> {
  const max = (await usedIds(env, projectId)).map((id) => id.slice(prefix.length + 1))
    .filter((s) => /^\d+$/.test(s)).reduce((m, s) => Math.max(m, Number(s)), 0)
  return `${prefix}-${String(max + 1).padStart(2, '0')}`
}

/** INSERT din rânduri în forma API-ului; coloanele necunoscute azi se sar. */
export function insertJson(db: D1Database, tableName: string, rows: Row[], conflict = ''): D1PreparedStatement[] {
  if (!rows.length) return []
  const t = table(tableName)
  const cols = Object.keys(t.cols).filter((c) => rows.some((r) => r[c] !== undefined))
  const data = rows.map((r) => Object.fromEntries(cols.map((c) => [c, toDb(t.cols[c], r[c])])))
  return [db.prepare(`INSERT INTO ${tableName} (${cols.join(',')}) SELECT ${cols.map((c) => `json_extract(value,'$.${c}')`).join(',')} FROM json_each(?1) WHERE true ${conflict}`)
    .bind(JSON.stringify(data))]
}
