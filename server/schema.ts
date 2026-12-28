// Tabelele expuse prin /rest/v1, tipurile coloanelor și REGULILE DE ACCES —
// un singur loc, în oglindă cu fostele politici RLS. O regulă primește numele
// coloanelor printr-o funcție, deci aceeași regulă judecă și rândul vechi
// (`t.wave`), și pe cel nou (valoarea din cerere).
import { ApiError, nowIso, type Q, type Row, type Who } from './core'

export type ColType = 'text' | 'int' | 'bool' | 'json' | 'ts'
export type Col = (name: string) => string
export type Policy = (c: Col, q: Q) => string
export interface Table {
  name: string
  cols: Record<string, ColType>
  read: Policy
  insert: Policy
  update: Policy
  del: Policy
  /** Valori puse de server când lipsesc din cerere. */
  defaults?: (who: Who) => Row
  /** Coloanele pe care un om (nu serviciul) are voie să le schimbe. */
  editable?: string[]
  /** Interogare în loc de tabel (fostele view-uri). */
  from?: (q: Q) => string
}

const NO: Policy = (_c, q) => (q.who.service ? '1' : '0')
const isAll = (q: Q) => q.who.all
const member = (pid: string, q: Q, write = false) => isAll(q) ? '1'
  : `EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=${pid} AND m.user_id=?1${write ? " AND m.role='write'" : ''})`
const seesNotes = (pid: string, q: Q) => isAll(q) ? '1'
  : `EXISTS(SELECT 1 FROM project_members n WHERE n.project_id=${pid} AND n.user_id=?1 AND n.can_see_notes=1)`
/** Valul 0 = Notițe: doar cu drept explicit. */
const waveOk = (pid: string, wave: string, q: Q) => isAll(q) ? '1' : `(${wave}<>0 OR ${seesNotes(pid, q)})`
/** Un tichet inexistent trece: refuzul vine din cheia străină, nu de aici. */
const issueOk = (id: string, q: Q) => isAll(q) ? '1'
  : `NOT EXISTS(SELECT 1 FROM issues x WHERE x.id=${id} AND x.wave=0 AND NOT ${seesNotes('x.project_id', q)})`
const viaIssue = (id: string, q: Q, write: boolean) => isAll(q) ? '1'
  : `EXISTS(SELECT 1 FROM issues y WHERE y.id=${id} AND ${member('y.project_id', q, write)})`
const viaObstacle = (id: string, q: Q, write: boolean) => isAll(q) ? '1'
  : `EXISTS(SELECT 1 FROM obstacles y WHERE y.id=${id} AND ${member('y.project_id', q, write)})`
/** Rândurile mele: nici adminul nu le vede pe ale altuia. */
const own: Policy = (c, q) => q.who.service ? '1' : `${c('user_id')}=?1`

const all = (p: Policy) => ({ insert: p, update: p, del: p })
const byProject = (extra: (c: Col, q: Q) => string = () => '1') => ({
  read: ((c, q) => `(${member(c('project_id'), q)} AND ${extra(c, q)})`) as Policy,
  ...all((c, q) => `(${member(c('project_id'), q, true)} AND ${extra(c, q)})`),
})
const withUser = (w: Who): Row => ({ user_id: w.uid })

const T: Table[] = [
  {
    name: 'projects',
    cols: { id: 'text', name: 'text', description: 'text', prefix: 'text', current_wave: 'int', accent: 'text', type: 'text', reminders_only: 'bool', last_number: 'int' },
    read: (c, q) => member(c('id'), q), ...all((_c, q) => (isAll(q) ? '1' : '0')),
  },
  {
    name: 'project_members',
    cols: { user_id: 'text', project_id: 'text', role: 'text', can_see_notes: 'bool' },
    read: (c, q) => isAll(q) ? '1' : `${c('user_id')}=?1`, ...all((_c, q) => (isAll(q) ? '1' : '0')),
  },
  {
    name: 'waves',
    cols: { project_id: 'text', number: 'int', name: 'text', label: 'text', position: 'int', archived_at: 'ts' },
    ...byProject((c, q) => waveOk(c('project_id'), c('number'), q)),
  },
  { name: 'themes', cols: { project_id: 'text', key: 'text', name: 'text', color: 'text' }, ...byProject() },
  {
    name: 'issues',
    cols: {
      id: 'text', project_id: 'text', title: 'text', details: 'text', theme: 'text', wave: 'int', done: 'bool', notes: 'text',
      selectors: 'json', scenarios: 'json', assignee_id: 'text', created_by: 'text', created_at: 'ts', urgent: 'bool',
      due_at: 'ts', all_day: 'bool', remind_at: 'ts', rrule: 'text', pinned_at: 'ts', ping_every: 'int', snoozed_from: 'ts', reminder_sent_at: 'ts',
    },
    ...byProject((c, q) => waveOk(c('project_id'), c('wave'), q)),
    defaults: (w) => ({ created_by: w.uid, created_at: nowIso() }),
  },
  {
    name: 'dependencies', cols: { issue_id: 'text', depends_on_id: 'text' },
    read: (c, q) => `(${viaIssue(c('issue_id'), q, false)} AND ${issueOk(c('issue_id'), q)} AND ${issueOk(c('depends_on_id'), q)})`,
    ...all((c, q) => `(${viaIssue(c('issue_id'), q, true)} AND ${issueOk(c('issue_id'), q)} AND ${issueOk(c('depends_on_id'), q)})`),
  },
  {
    name: 'assignees', cols: { id: 'text', name: 'text', user_id: 'text' },
    read: () => '1', ...all((c, q) => isAll(q) ? '1' : `(${c('user_id')} IS NULL OR ${c('user_id')}=?1)`),
    defaults: () => ({ id: crypto.randomUUID() }),
  },
  {
    name: 'issue_events',
    cols: { id: 'text', issue_id: 'text', project_id: 'text', kind: 'text', author_id: 'text', body: 'text', created_at: 'ts', edited_at: 'ts', handoff_from: 'text', handoff_to: 'text' },
    read: (c, q) => `(${member(c('project_id'), q)} AND ${issueOk(c('issue_id'), q)})`,
    insert: (c, q) => q.who.service ? '1' : `(${c('author_id')}=?1 AND ${member(c('project_id'), q, true)} AND ${issueOk(c('issue_id'), q)})`,
    update: (c, q) => q.who.service ? '1' : `(${c('kind')}='comment' AND ${c('author_id')}=?1 AND ${issueOk(c('issue_id'), q)} AND ${member(c('project_id'), q)})`,
    del: (c, q) => q.who.service ? '1' : `(${c('kind')}='comment' AND (${q.who.admin ? '1' : `${c('author_id')}=?1`}) AND ${issueOk(c('issue_id'), q)} AND ${member(c('project_id'), q)})`,
    editable: ['body'],
    defaults: () => ({ id: crypto.randomUUID(), created_at: nowIso() }),
  },
  { name: 'issue_seen', cols: { user_id: 'text', issue_id: 'text', seen_at: 'ts' }, read: own, ...all(own), defaults: (w) => ({ ...withUser(w), seen_at: nowIso() }) },
  {
    name: 'attachments',
    cols: { id: 'text', issue_id: 'text', project_id: 'text', path: 'text', filename: 'text', size: 'int', content_type: 'text', created_at: 'ts', event_id: 'text' },
    ...byProject((c, q) => issueOk(c('issue_id'), q)),
    defaults: () => ({ id: crypto.randomUUID(), created_at: nowIso() }),
  },
  {
    name: 'obstacles',
    cols: { id: 'text', project_id: 'text', title: 'text', detail: 'text', owner: 'text', state: 'text', blocking: 'bool', bypass: 'text', evidence: 'text', asked_at: 'ts', resolved_at: 'ts', position: 'int' },
    ...byProject(),
  },
  {
    name: 'obstacle_issues', cols: { obstacle_id: 'text', issue_id: 'text' },
    read: (c, q) => `(${viaObstacle(c('obstacle_id'), q, false)} AND ${issueOk(c('issue_id'), q)})`,
    ...all((c, q) => `(${viaObstacle(c('obstacle_id'), q, true)} AND ${issueOk(c('issue_id'), q)})`),
  },
  {
    name: 'obstacle_deps', cols: { obstacle_id: 'text', depends_on_id: 'text' },
    read: (c, q) => viaObstacle(c('obstacle_id'), q, false), ...all((c, q) => viaObstacle(c('obstacle_id'), q, true)),
  },
  {
    name: 'issues_trash',
    cols: { id: 'text', issue_id: 'text', project_id: 'text', title: 'text', deleted_at: 'ts', deleted_by: 'text', issue: 'json', deps: 'json', obstacles: 'json', events: 'json', attachments: 'json', seen: 'json', paths: 'json' },
    read: (c, q) => `(${member(c('project_id'), q)} AND ${waveOk(c('project_id'), `json_extract(${c('issue')},'$.wave')`, q)})`, ...all(NO),
  },
  {
    name: 'trash_rows',
    cols: { id: 'text', issue_id: 'text', project_id: 'text', title: 'text', deleted_at: 'ts', deleted_by: 'text', deleted_by_name: 'text' },
    from: () => `(SELECT r.*, (SELECT a.name FROM assignees a WHERE a.user_id=r.deleted_by ORDER BY a.name LIMIT 1) AS deleted_by_name FROM issues_trash r)`,
    read: (c, q) => `(${member(c('project_id'), q)} AND ${waveOk(c('project_id'), `json_extract(${c('issue')},'$.wave')`, q)})`, ...all(() => '0'),
  },
  {
    name: 'inbox_rows',
    cols: { issue_id: 'text', project_id: 'text', title: 'text', done: 'bool', due_at: 'ts', assignee_id: 'text', last_event_at: 'ts', last_foreign_at: 'ts', last_foreign_author: 'text', seen_at: 'ts', wave: 'int' },
    from: () => `(SELECT i.id AS issue_id, i.project_id, i.title, i.done, i.due_at, i.assignee_id, i.wave,
      (SELECT e.created_at FROM issue_events e WHERE e.issue_id=i.id ORDER BY e.created_at DESC LIMIT 1) AS last_event_at,
      (SELECT e.created_at FROM issue_events e WHERE e.issue_id=i.id AND e.author_id IS NOT ?1 ORDER BY e.created_at DESC LIMIT 1) AS last_foreign_at,
      (SELECT e.author_id FROM issue_events e WHERE e.issue_id=i.id AND e.author_id IS NOT ?1 ORDER BY e.created_at DESC LIMIT 1) AS last_foreign_author,
      (SELECT s.seen_at FROM issue_seen s WHERE s.issue_id=i.id AND s.user_id=?1) AS seen_at
      FROM issues i WHERE i.assignee_id=(SELECT a.id FROM assignees a WHERE a.user_id=?1))`,
    read: (c, q) => `(${member(c('project_id'), q)} AND ${waveOk(c('project_id'), c('wave'), q)})`, ...all(() => '0'),
  },
  {
    name: 'push_subscriptions',
    cols: { id: 'text', user_id: 'text', endpoint: 'text', p256dh: 'text', auth: 'text', ua: 'text', created_at: 'ts', last_error: 'text', last_error_at: 'ts' },
    read: own, ...all(own), defaults: (w) => ({ ...withUser(w), id: crypto.randomUUID() }),
  },
  { name: 'device_presence', cols: { user_id: 'text', device: 'text', active_at: 'ts' }, read: own, ...all(own), defaults: withUser },
  { name: 'pinned_items', cols: { user_id: 'text', kind: 'text', ref: 'text', position: 'int', created_at: 'ts' }, read: own, ...all(own), defaults: withUser },
  {
    name: 'saved_filters',
    cols: { id: 'text', user_id: 'text', name: 'text', icon: 'text', rules: 'json', position: 'int', created_at: 'ts' },
    read: own, ...all(own), defaults: (w) => ({ ...withUser(w), id: crypto.randomUUID() }),
  },
]
export const TABLES = new Map(T.map((t) => [t.name, t]))
export function table(name: string): Table {
  const t = TABLES.get(name)
  if (!t) throw new ApiError('PGRST205', `Could not find the table '${name}'`, 404)
  return t
}
export function colType(t: Table, c: string): ColType {
  if (!Object.hasOwn(t.cols, c)) throw new ApiError('42703', `column ${t.name}.${c} does not exist`)
  return t.cols[c]
}

/** Valoare din cerere → cum stă în bază. */
export function toDb(type: ColType, v: unknown): unknown {
  if (v === null || v === undefined) return null
  switch (type) {
    case 'bool':
      if (v === true || v === 'true' || v === 't' || v === 1) return 1
      if (v === false || v === 'false' || v === 'f' || v === 0) return 0
      throw new ApiError('22P02', 'invalid input syntax for type boolean')
    case 'int': {
      const n = typeof v === 'string' && v.trim() !== '' ? Number(v) : v
      if (typeof n !== 'number' || !Number.isInteger(n)) throw new ApiError('22P02', 'invalid input syntax for type integer')
      return n
    }
    case 'ts': {
      // Un „+02:00" necodat în URL ajunge cu spațiu în loc de plus.
      const d = new Date(typeof v === 'string' ? v.replace(/ (\d\d:?\d\d)$/, '+$1') : (v as number))
      if (!Number.isFinite(d.getTime())) throw new ApiError('22007', 'invalid input syntax for type timestamp')
      return d.toISOString()
    }
    case 'json': return JSON.stringify(v)
    default:
      if (typeof v === 'object') throw new ApiError('22P02', 'invalid input syntax for type text')
      return String(v)
  }
}
/** Rând din bază → cum îl așteaptă clientul. */
export function fromDb(t: Table, r: Row): Row {
  const out: Row = {}
  for (const k of Object.keys(r)) {
    const type = t.cols[k]
    if (!type) continue // coloană internă (ex. `issue` din trash_rows)
    const v = r[k]
    out[k] = v === null ? null : type === 'bool' ? v === 1 : type === 'json' ? JSON.parse(v) : v
  }
  return out
}
export function rowToDb(t: Table, r: Row): Row {
  const out: Row = {}
  for (const k of Object.keys(r)) {
    if (!Object.hasOwn(t.cols, k)) throw new ApiError('PGRST204', `Could not find the '${k}' column of '${t.name}'`)
    out[k] = toDb(t.cols[k], r[k])
  }
  return out
}
