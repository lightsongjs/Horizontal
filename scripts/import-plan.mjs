// Ce trece din Supabase în D1 — regula, într-un singur loc, folosită și la
// import, și la verificare. Decizia omului (28 dec. 2026): tichetele deschise din
// toate proiectele; închisele doar din Horizontal (h) și Neveon Ticketing (nk).
import fs from 'node:fs'
export const KEEP_CLOSED = new Set(['h', 'nk'])
const TS = /_at$/
const JSON_COLS = new Set(['selectors', 'scenarios', 'rules'])
const BOOL = new Set(['done', 'urgent', 'all_day', 'reminders_only', 'can_see_notes', 'blocking'])

/** Tabel → rânduri în forma D1, în ordinea cerută de cheile străine. */
export function plan(file = '.export/db.json') {
  const d = JSON.parse(fs.readFileSync(file, 'utf8'))
  const issues = d.issues.filter((i) => !i.done || KEEP_CLOSED.has(i.project_id))
  const kept = new Set(issues.map((i) => i.id))
  const mine = (r) => kept.has(r.issue_id)
  const usedWaves = new Set(issues.map((i) => `${i.project_id}/${i.wave}`))
  const top = (p) => [...d.issues.filter((i) => i.project_id === p.id).map((i) => i.id), ...d.issues_trash.filter((t) => t.project_id === p.id).map((t) => t.issue_id)]
    .map((id) => id.slice(p.prefix.length + 1)).filter((s) => /^\d+$/.test(s)).reduce((m, s) => Math.max(m, Number(s)), 0)
  const raw = {
    users: d._users.map((u) => ({ ...u, email: u.email.toLowerCase() })),
    projects: d.projects.map((p) => ({ ...p, last_number: top(p) })),
    project_members: d.project_members,
    // Notițele și sprintul activ rămân mereu; restul, doar dacă au tichete aduse.
    waves: d.waves.filter((w) => KEEP_CLOSED.has(w.project_id) || w.number === 0 || usedWaves.has(`${w.project_id}/${w.number}`)
      || d.projects.some((p) => p.id === w.project_id && p.current_wave === w.number)),
    themes: d.themes,
    assignees: d.assignees,
    issues,
    dependencies: d.dependencies.filter((x) => kept.has(x.issue_id) && kept.has(x.depends_on_id)),
    issue_events: d.issue_events.filter(mine),
    issue_seen: d.issue_seen.filter(mine),
    attachments: d.attachments.filter(mine),
    obstacles: d.obstacles,
    obstacle_issues: d.obstacle_issues.filter(mine),
    obstacle_deps: d.obstacle_deps,
    pinned_items: d.pinned_items,
    saved_filters: d.saved_filters,
  }
  const out = {}
  for (const [t, rows] of Object.entries(raw)) {
    out[t] = rows.map((r) => Object.fromEntries(Object.entries(r).map(([k, v]) => [k,
      v === null || v === undefined ? null
        : BOOL.has(k) ? (v ? 1 : 0)
          : JSON_COLS.has(k) ? JSON.stringify(v)
            : TS.test(k) ? new Date(v).toISOString() : v])))
  }
  return { tables: out, source: d }
}
export const PK = {
  users: ['id'], projects: ['id'], project_members: ['user_id', 'project_id'], waves: ['project_id', 'number'], themes: ['project_id', 'key'], assignees: ['id'],
  issues: ['id'], dependencies: ['issue_id', 'depends_on_id'], issue_events: ['id'], issue_seen: ['user_id', 'issue_id'], attachments: ['id'],
  obstacles: ['id'], obstacle_issues: ['obstacle_id', 'issue_id'], obstacle_deps: ['obstacle_id', 'depends_on_id'], pinned_items: ['user_id', 'kind', 'ref'], saved_filters: ['id'],
}
