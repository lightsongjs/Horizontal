// Supabase-backed repository. Maps the normalized DB (issues + dependencies
// edge table, per-project waves and themes) to/from the app's models.

import { requireSupabase } from '../lib/supabase'
import type { Assignee, InboxRow, Issue, IssueEvent, Obstacle, ObstacleLink, ProjectMember, Theme, Wave } from '../lib/types'
import { nextIssueId } from '../lib/issueId'
import { buildNewProject, initialWaves } from '../lib/newProject'
import { nextPinPosition, type Pin, type PinKind } from '../lib/pins'
import { isFilterIcon, normalizeRules, type SavedFilter } from '../lib/savedFilters'
import { sortTrash, type TrashItem } from '../lib/trash'
import { summarizeThreads } from '../lib/thread'
import { pathsForProject, removeObjects } from './attachments'
import { themeKey, type DueRange, type NewIssue, type NewObstacle, type NewProject, type NewThreadPost, type Repository } from './repository'

interface IssueRow {
  id: string
  project_id: string
  title: string
  // DB column is `details` (avoids the reserved word `desc`).
  details: string
  theme: string | null
  wave: number
  done: boolean
  selectors: unknown
  scenarios: unknown
  assignee_id: string | null
  created_by: string | null
  created_at: string
  urgent: boolean
  due_at: string | null
  all_day: boolean
  remind_at: string | null
  rrule: string | null
  // `migration-pinned-tasks.sql`. Opțional: pe o bază fără migrare `select('*')`
  // nu-l aduce, iar tichetul e pur și simplu nefixat.
  pinned_at?: string | null
  // `migration-ping-series.sql`. Opțional din același motiv: fără migrare
  // tichetul nu e o serie.
  ping_every?: number | null
  // `migration-snoozed-from.sql`. Opțional din același motiv: fără migrare
  // nicio sarcină nu e amânată.
  snoozed_from?: string | null
}

/**
 * Postgres întoarce `2026-08-24T14:00:00+00:00`, iar `toISOString()` produce
 * `...000Z`. Canonizăm la ISO-Z la intrare, ca modelul să aibă UN format și
 * comparațiile pe text (bucketizarea pe zile) să nu depindă de backend.
 */
function isoOrNull(v: string | null | undefined): string | null {
  return v ? new Date(v).toISOString() : null
}

/**
 * Coloanele pe care le citește `rowToIssue` — nu `*`. `*` aducea și `notes`
 * (câmpul vechi, scos din API, dar rămas în tabel: ~20% din lista tichetelor
 * deschise) și `reminder_sent_at`. O coloană nouă în `IssueRow` intră și aici.
 * `details` rămâne: foaia de tichet se deschide din rândul listei, cu tot cu
 * descrierea, și tot din el offline (`viteza-deschidere.md`).
 */
const ISSUE_COLS = 'id, project_id, title, details, theme, wave, done, selectors, scenarios, assignee_id, created_by, created_at, urgent, due_at, all_day, remind_at, rrule, pinned_at, ping_every, snoozed_from'

function rowToIssue(row: IssueRow, depsByIssue: Record<string, string[]>): Issue {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    desc: row.details,
    theme: row.theme ?? '',
    wave: row.wave,
    deps: depsByIssue[row.id] ?? [],
    done: row.done,
    selectors: Array.isArray(row.selectors) ? (row.selectors as string[]) : [],
    scenarios: Array.isArray(row.scenarios) ? (row.scenarios as { text: string; kind: string }[]).map((s) => ({ text: s.text, kind: s.kind as import('../lib/types').ScenarioKind })) : [],
    assigneeId: row.assignee_id ?? null,
    createdBy: row.created_by ?? null,
    // Canonizat prin isoOrNull, ca la IssueEvent.createdAt mai jos — Postgres
    // întoarce `+00:00`, modelul vrea un singur format ISO-Z.
    createdAt: isoOrNull(row.created_at) ?? row.created_at,
    urgent: row.urgent ?? false,
    dueAt: isoOrNull(row.due_at),
    allDay: row.all_day ?? true,
    remindAt: isoOrNull(row.remind_at),
    snoozedFrom: isoOrNull(row.snoozed_from),
    rrule: row.rrule ?? null,
    pingEvery: row.ping_every ?? null,
    pinnedAt: isoOrNull(row.pinned_at),
  }
}

interface ObstacleRow {
  id: string
  project_id: string
  title: string
  detail: string
  owner: string
  state: string
  blocking: boolean
  bypass: string | null
  evidence: string
  asked_at: string | null
  resolved_at: string | null
  position: number
}

function rowToObstacle(row: ObstacleRow, depsById: Record<string, string[]>): Obstacle {
  return {
    id: row.id,
    projectId: row.project_id,
    title: row.title,
    detail: row.detail ?? '',
    owner: row.owner ?? '',
    state: row.state as Obstacle['state'],
    blocking: row.blocking ?? true,
    bypass: row.bypass ?? null,
    evidence: (row.evidence ?? 'necunoscut') as Obstacle['evidence'],
    askedAt: isoOrNull(row.asked_at),
    resolvedAt: isoOrNull(row.resolved_at),
    deps: depsById[row.id] ?? [],
    position: row.position ?? 0,
  }
}

/** Următorul id liber de obstacol, cu „O" ca la localRepository. */
function nextObstacleId(existing: string[], prefix: string): string {
  const pre = `${prefix}-O`
  const max = existing
    .map((id) => Number(id.slice(pre.length)))
    .filter((n) => Number.isFinite(n))
    .reduce((a, b) => Math.max(a, b), 0)
  return `${pre}${String(max + 1).padStart(2, '0')}`
}

interface EventRow {
  id: string
  issue_id: string
  project_id: string
  kind: 'comment' | 'handoff'
  author_id: string | null
  body: string
  handoff_from: string | null
  handoff_to: string | null
  created_at: string
  edited_at: string | null
}

export function rowToEvent(row: EventRow): IssueEvent {
  return {
    id: row.id,
    issueId: row.issue_id,
    projectId: row.project_id,
    kind: row.kind,
    authorId: row.author_id ?? null,
    body: row.body ?? '',
    handoffFrom: row.handoff_from ?? null,
    handoffTo: row.handoff_to ?? null,
    // Canonizat prin isoOrNull: `src/lib/thread.ts` compară momente, iar
    // PostgREST întoarce `+00:00` pentru un timestamp scris din client cu `Z`.
    createdAt: isoOrNull(row.created_at) ?? row.created_at,
    editedAt: isoOrNull(row.edited_at),
  }
}

interface InboxRowRaw {
  issue_id: string
  project_id: string
  title: string
  done: boolean
  assignee_id: string | null
  last_event_at: string | null
  last_foreign_at: string | null
  last_foreign_author: string | null
  seen_at: string | null
}

/**
 * `archivedAt` numai dacă baza are coloana (`migration-wave-archive.sql`):
 * absentă = arhivarea nu se oferă, în loc de o scriere care ar pica.
 */
function waveArchive(row: Record<string, unknown>): Pick<Wave, 'archivedAt'> {
  return 'archived_at' in row ? { archivedAt: isoOrNull(row.archived_at as string | null) } : {}
}

export function rowToInboxRow(row: InboxRowRaw): InboxRow {
  return {
    issueId: row.issue_id,
    projectId: row.project_id,
    title: row.title,
    done: row.done,
    assigneeId: row.assignee_id ?? null,
    lastEventAt: isoOrNull(row.last_event_at),
    lastForeignAt: isoOrNull(row.last_foreign_at),
    lastForeignAuthor: row.last_foreign_author ?? null,
    seenAt: isoOrNull(row.seen_at),
  }
}

/** Cât arată ecranul „Coș" deodată; mai vechi de 30 de zile oricum nu stau. */
const TRASH_LIMIT = 300

interface TrashRow {
  id: string
  issue_id: string
  project_id: string
  title: string
  deleted_at: string
  deleted_by: string | null
  deleted_by_name: string | null
}

export function rowToTrashItem(row: TrashRow): TrashItem {
  return {
    id: row.id,
    issueId: row.issue_id,
    projectId: row.project_id,
    title: row.title,
    deletedAt: row.deleted_at,
    deletedBy: row.deleted_by,
    deletedByName: row.deleted_by_name,
  }
}

export function rowToSavedFilter(row: Record<string, unknown>): SavedFilter {
  return {
    id: String(row.id),
    name: String(row.name ?? ''),
    icon: isFilterIcon(row.icon) ? row.icon : 'filter',
    rules: normalizeRules(row.rules),
    position: Number(row.position ?? 0),
  }
}

export function createSupabaseRepository(): Repository {
  const db = requireSupabase()

  async function loadDeps(issueIds?: string[]): Promise<Record<string, string[]>> {
    let query = db.from('dependencies').select('issue_id, depends_on_id')
    if (issueIds?.length) query = query.in('issue_id', issueIds)
    const { data, error } = await query
    if (error) throw error
    const map: Record<string, string[]> = {}
    for (const r of data ?? []) (map[r.issue_id] ??= []).push(r.depends_on_id)
    return map
  }

  /**
   * Doar rândurile. Triggerul coșului (`supabase/migration-trash.sql`) pune
   * deoparte tichetul cu tot ce ia cascada, iar octeții pozelor RĂMÂN în
   * bucket: o restaurare le aduce înapoi rândurile, iar `purge-trash` îi șterge
   * abia când tichetul iese din coș (definitiv sau după 30 de zile).
   */
  async function deleteIssuesImpl(ids: string[]): Promise<void> {
    if (ids.length === 0) return
    const { error } = await db.from('issues').delete().in('id', ids)
    if (error) throw error
  }

  /** Un insert, cu numărul calculat acum. Vezi `createIssue` pentru cursă. */
  async function createIssueOnce(input: NewIssue): Promise<Issue> {
    // Prin funcție, nu `from('issues')`: RLS ascunde notițele (valul 0) unui
    // client fără drept, iar „cel mai mare + 1" ar fi nimerit numărul unei notițe.
    const { data: existing, error: exErr } = await db.rpc('project_issue_ids', { p_project: input.projectId })
    if (exErr) throw exErr
    const { data: proj, error: pErr } = await db
      .from('projects')
      .select('prefix, current_wave')
      .eq('id', input.projectId)
      .single()
    if (pErr) throw pErr

    const id = nextIssueId((existing ?? []).map((r: { id: string }) => r.id), proj.prefix)
    // `getSession()` citește de obicei sesiunea locală, fără rundă către
    // rețea — dar nu e GARANTAT: cu un token aproape de expirare, chiar
    // `getSession()` îl reîmprospătează pe loc, ceea ce E o cerere de
    // rețea. Oricum, nu e o presupunere despre altcineva, e „cine suntem
    // noi", exact ce va scrie `default auth.uid()` din migrare. Fără asta,
    // ecoul optimist de mai jos ar întoarce `createdBy: null`, iar un card
    // de dependență deschis pe tichetul ăsta ÎNAINTE de următorul fetch
    // complet ar arăta gol în loc de „creat de <nume>", deși rândul din
    // bază e deja corect.
    const { data: sess } = await db.auth.getSession()
    const issue: Issue = {
      id,
      projectId: input.projectId,
      title: input.title,
      desc: input.desc ?? '',
      theme: input.theme ?? '',
      wave: input.wave ?? proj.current_wave,
      deps: input.deps ?? [],
      done: false,
      selectors: input.selectors ?? [],
      scenarios: (input.scenarios ?? []).map((s) => ({ text: s.text, kind: s.kind as import('../lib/types').ScenarioKind })),
      assigneeId: input.assigneeId ?? null,
      // Nu se trimit la insert: `created_at` are `default now()`, iar
      // `created_by` are `default auth.uid()` (migrare) — TRIMIS explicit
      // aici ar bloca acel default (un `null` explicit e o valoare, nu o
      // absență). Aproximăm doar ecoul întors, ca „creat de X" să apară
      // instant, fără o rundă suplimentară.
      createdBy: sess.session?.user.id ?? null,
      createdAt: new Date().toISOString(),
      urgent: input.urgent ?? false,
      dueAt: isoOrNull(input.dueAt),
      allDay: input.allDay ?? true,
      remindAt: isoOrNull(input.remindAt),
      rrule: input.rrule ?? null,
      pingEvery: input.pingEvery ?? null,
      // Un tichet nou nu se naște fixat; coloana nu intră în insert, deci
      // crearea merge și pe o bază fără `migration-pinned-tasks.sql`.
      pinnedAt: null,
    }
    const { error } = await db.from('issues').insert({
      id: issue.id,
      project_id: issue.projectId,
      title: issue.title,
      details: issue.desc,
      theme: issue.theme || null,
      wave: issue.wave,
      done: issue.done,
      selectors: issue.selectors,
      scenarios: issue.scenarios,
      assignee_id: input.assigneeId ?? null,
      urgent: issue.urgent,
      due_at: issue.dueAt,
      all_day: issue.allDay,
      remind_at: issue.remindAt,
      rrule: issue.rrule,
      // Numai pe o serie: coloana vine din `migration-ping-series.sql`, iar un
      // tichet obișnuit trebuie să se poată crea și pe o bază fără ea.
      ...(issue.pingEvery ? { ping_every: issue.pingEvery } : {}),
    })
    // Marcat: doar ACEST 23505 înseamnă „numărul era luat" (vezi `createIssue`).
    if (error) throw Object.assign(error, { atIssueInsert: true })
    if (issue.deps.length) {
      const { error: dErr } = await db
        .from('dependencies')
        .insert(issue.deps.map((d) => ({ issue_id: issue.id, depends_on_id: d })))
      if (dErr) throw dErr
    }
    return issue
  }

  return {
    async listProjects() {
      const { data, error } = await db.from('projects').select('*').order('name')
      if (error) throw error
      return (data ?? []).map((p) => ({
        id: p.id,
        name: p.name,
        description: p.description,
        prefix: p.prefix,
        currentWave: p.current_wave,
        accent: p.accent,
        type: (p.type ?? 'personal') as 'personal' | 'work',
        remindersOnly: p.reminders_only === true,
      }))
    },

    async createProject(input: NewProject) {
      const project = buildNewProject(input)
      const { error } = await db.from('projects').insert({
        id: project.id,
        name: project.name,
        description: project.description,
        prefix: project.prefix,
        current_wave: project.currentWave,
        accent: project.accent,
        type: project.type,
      })
      if (error) throw error
      const { error: wErr } = await db
        .from('waves')
        .insert(initialWaves(project.id).map((w) => ({ project_id: w.projectId, number: w.number, name: w.name, label: w.label, position: w.position })))
      if (wErr) throw wErr
      return project
    },

    async updateProject(id, patch) {
      const row: Record<string, unknown> = {}
      if (patch.name !== undefined) row.name = patch.name
      if (patch.description !== undefined) row.description = patch.description
      if (patch.accent !== undefined) row.accent = patch.accent
      if (patch.type !== undefined) row.type = patch.type
      if (patch.remindersOnly !== undefined) row.reminders_only = patch.remindersOnly
      const { data, error } = await db.from('projects').update(row).eq('id', id).select('*').single()
      if (error) throw error
      return { id: data.id, name: data.name, description: data.description, prefix: data.prefix, currentWave: data.current_wave, accent: data.accent, type: (data.type ?? 'personal') as 'personal' | 'work', remindersOnly: data.reminders_only === true }
    },

    async deleteProject(id) {
      // Ștergerea proiectului cascadează prin FK până la attachments, deci
      // căile trebuie citite acum. `project_id` denormalizat face asta o
      // singură interogare indexată, nu o plimbare paginată prin Storage.
      const paths = await pathsForProject(id)
      const { error } = await db.from('projects').delete().eq('id', id)
      if (error) throw error
      await removeObjects(paths)
    },

    async listWaves(projectId: string) {
      const { data, error } = await db.from('waves').select('*').eq('project_id', projectId).order('position')
      if (error) throw error
      return (data ?? []).map((w) => ({
        projectId: w.project_id,
        number: w.number,
        name: w.name,
        // Coloana e nulabilă (valuri create direct în bază); `Wave.label` e text.
        label: w.label ?? '',
        position: w.position,
        ...waveArchive(w),
      }))
    },

    async createWave(projectId: string, name: string, label = '', at?: number) {
      const { data: rows, error: exErr } = await db.from('waves').select('number, position').eq('project_id', projectId)
      if (exErr) throw exErr
      const number = (rows ?? []).reduce((m, w) => Math.max(m, w.number), 0) + 1
      const position = at ?? (rows ?? []).reduce((m, w) => Math.max(m, w.position), -1) + 1
      const wave: Wave = { projectId, number, name, label, position }
      const { error } = await db.from('waves').insert({ project_id: projectId, number, name, label, position })
      if (error) throw error
      return wave
    },

    async updateWave(projectId, number, patch) {
      const row: Record<string, unknown> = {}
      if (patch.name !== undefined) row.name = patch.name
      if (patch.label !== undefined) row.label = patch.label
      if (patch.position !== undefined) row.position = patch.position
      if (patch.archivedAt !== undefined) row.archived_at = patch.archivedAt
      const { data, error } = await db
        .from('waves')
        .update(row)
        .eq('project_id', projectId)
        .eq('number', number)
        .select('*')
        .single()
      if (error) throw error
      return { projectId: data.project_id, number: data.number, name: data.name, label: data.label ?? '', position: data.position, ...waveArchive(data) }
    },

    async deleteWave(projectId, number) {
      if (number === 0) throw new Error('The Scratchpad wave cannot be deleted')
      const { error } = await db.from('waves').delete().eq('project_id', projectId).eq('number', number)
      if (error) throw error
    },

    async listThemes(projectId: string) {
      const { data, error } = await db.from('themes').select('*').eq('project_id', projectId).order('name')
      if (error) throw error
      return (data ?? []).map((t) => ({ projectId: t.project_id, key: t.key, name: t.name, color: t.color }))
    },

    async createTheme(projectId: string, name: string, color: string) {
      const { data: rows, error: exErr } = await db.from('themes').select('key').eq('project_id', projectId)
      if (exErr) throw exErr
      const key = themeKey(name, (rows ?? []).map((r) => r.key))
      const theme: Theme = { projectId, key, name, color }
      const { error } = await db.from('themes').insert({ project_id: projectId, key, name, color })
      if (error) throw error
      return theme
    },

    async updateTheme(projectId, key, patch) {
      const row: Record<string, unknown> = {}
      if (patch.name !== undefined) row.name = patch.name
      if (patch.color !== undefined) row.color = patch.color
      const { data, error } = await db
        .from('themes')
        .update(row)
        .eq('project_id', projectId)
        .eq('key', key)
        .select('*')
        .single()
      if (error) throw error
      return { projectId: data.project_id, key: data.key, name: data.name, color: data.color }
    },

    async deleteTheme(projectId, key) {
      // Clear the theme from any issue first, then drop the theme row.
      const { error: clrErr } = await db
        .from('issues')
        .update({ theme: null })
        .eq('project_id', projectId)
        .eq('theme', key)
      if (clrErr) throw clrErr
      const { error } = await db.from('themes').delete().eq('project_id', projectId).eq('key', key)
      if (error) throw error
    },

    async listIssues(projectId: string) {
      const { data, error } = await db.from('issues').select(ISSUE_COLS).eq('project_id', projectId).order('id')
      if (error) throw error
      const issueIds = (data as IssueRow[]).map((r) => r.id)
      const deps = await loadDeps(issueIds)
      return (data as IssueRow[]).map((row) => rowToIssue(row, deps))
    },

    async listDueIssues({ to, doneFrom }: DueRange) {
      // O singură interogare pentru toate cele trei liste. `or` ține regula din
      // `DueRange`: nefinalizatele fără limită în jos, bifatele doar recente.
      // Indexul parțial `issues_due_idx` acoperă `lt('due_at', …)`.
      const { data, error } = await db
        .from('issues')
        .select(ISSUE_COLS)
        .not('due_at', 'is', null)
        .lt('due_at', to)
        .or(`done.eq.false,due_at.gte.${doneFrom}`)
        .order('due_at')
      if (error) throw error
      const rows = (data ?? []) as IssueRow[]
      const deps = await loadDeps(rows.map((r) => r.id))
      return rows.map((row) => rowToIssue(row, deps))
    },

    async listClosedIssues() {
      const { data, error } = await db.from('issues').select(ISSUE_COLS).eq('done', true)
        .order('created_at', { ascending: false }).limit(3000)
      if (error) throw error
      return ((data ?? []) as IssueRow[]).map((row) => rowToIssue(row, {}))
    },

    async countDoneByProject() {
      const { data, error } = await db.from('issues').select('project_id').eq('done', true)
      if (error) throw error
      const out: Record<string, number> = {}
      for (const r of (data ?? []) as { project_id: string }[]) out[r.project_id] = (out[r.project_id] ?? 0) + 1
      return out
    },

    async listOpenIssues() {
      // Fără ordonare pe server: ecranele își fac singure ordinea (proiect,
      // scadență). Dependențele pe bucăți: un `in` cu sute de ID-uri ar lungi
      // URL-ul cererii peste ce acceptă un proxy. Bucățile pleacă deodată —
      // una după alta, 348 de tichete deschise făceau trei drumuri în șir
      // (`pg_stat_statements`, 2026-11-27: cea mai chemată interogare).
      const { data, error } = await db.from('issues').select(ISSUE_COLS).eq('done', false)
      if (error) throw error
      const rows = (data ?? []) as IssueRow[]
      const chunks: string[][] = []
      for (let i = 0; i < rows.length; i += 150) chunks.push(rows.slice(i, i + 150).map((r) => r.id))
      const deps: Record<string, string[]> = Object.assign({}, ...await Promise.all(chunks.map((ids) => loadDeps(ids))))
      return rows.map((row) => rowToIssue(row, deps))
    },

    async createIssue(input: NewIssue) {
      // Numărul îl alege clientul („cel mai mare + 1"), deci doi clienți pot alege
      // același — laptopul și fereastra de quick add de pe telefon. 23505 = nimic
      // nu s-a scris: se recitește și se ia numărul următor.
      for (let attempt = 1; ; attempt++) {
        try {
          return await createIssueOnce(input)
        } catch (e) {
          // Numai insertul tichetului: un 23505 din dependențe vine DUPĂ ce tichetul
          // există, iar o reîncercare ar crea încă unul.
          const err = e as { code?: string; atIssueInsert?: boolean }
          if (err.code !== '23505' || !err.atIssueInsert || attempt >= 3) throw e
        }
      }
    },

    async updateIssue(id: string, patch: Partial<Issue>) {
      const row: Record<string, unknown> = {}
      if (patch.title !== undefined) row.title = patch.title
      if (patch.desc !== undefined) row.details = patch.desc
      if (patch.theme !== undefined) row.theme = patch.theme || null
      if (patch.wave !== undefined) row.wave = patch.wave
      if (patch.done !== undefined) row.done = patch.done
      if (patch.selectors !== undefined) row.selectors = patch.selectors
      if (patch.scenarios !== undefined) row.scenarios = patch.scenarios
      if ('assigneeId' in patch) row.assignee_id = patch.assigneeId ?? null
      if ('urgent' in patch) row.urgent = patch.urgent ?? false
      // `in patch`, nu `!== undefined`: ștergerea unei scadențe trimite `null`,
      // iar un câmp absent nu trebuie confundat cu unul golit intenționat.
      if ('dueAt' in patch) row.due_at = patch.dueAt ?? null
      if ('allDay' in patch) row.all_day = patch.allDay ?? true
      if ('remindAt' in patch) row.remind_at = patch.remindAt ?? null
      if ('snoozedFrom' in patch) row.snoozed_from = patch.snoozedFrom ?? null
      if ('rrule' in patch) row.rrule = patch.rrule ?? null
      if ('pingEvery' in patch) row.ping_every = patch.pingEvery ?? null
      if ('pinnedAt' in patch) row.pinned_at = patch.pinnedAt ?? null
      if (Object.keys(row).length) {
        const { error } = await db.from('issues').update(row).eq('id', id)
        if (error) throw error
      }

      if (patch.deps !== undefined) {
        const { error: delErr } = await db.from('dependencies').delete().eq('issue_id', id)
        if (delErr) throw delErr
        if (patch.deps.length) {
          const { error: insErr } = await db
            .from('dependencies')
            .insert(patch.deps.map((d) => ({ issue_id: id, depends_on_id: d })))
          if (insErr) throw insErr
        }
      }

      const { data, error } = await db.from('issues').select(ISSUE_COLS).eq('id', id).single()
      if (error) throw error
      const deps = await loadDeps([(data as IssueRow).id])
      return rowToIssue(data as IssueRow, deps)
    },

    async deleteIssue(id: string) {
      await deleteIssuesImpl([id])
    },

    async deleteIssues(ids: string[]) {
      await deleteIssuesImpl(ids)
    },

    async moveIssue(id: string, targetProjectId: string) {
      const { data, error } = await db.rpc('move_issue', { p_id: id, p_target: targetProjectId })
      // PGRST202 = funcția nu există: migrarea n-a fost rulată pe baza asta.
      // Un „Could not find the function…" n-ar spune omului nimic util.
      if (error?.code === 'PGRST202') throw new Error('Mutarea între proiecte nu e încă activă pe server (lipsește migrarea).')
      if (error) throw error
      // Refuzurile (`HZM0x`) vin cu mesajul românesc din `raise exception`.
      const { data: row, error: rErr } = await db.from('issues').select(ISSUE_COLS).eq('id', data as string).single()
      if (rErr) throw rErr
      // Fără dependențe, prin definiție: `move_issue` refuză orice dependență.
      return rowToIssue(row as IssueRow, {})
    },

    async listTrash() {
      const { data, error } = await db
        .from('trash_rows')
        .select('id, issue_id, project_id, title, deleted_at, deleted_by, deleted_by_name')
        .order('deleted_at', { ascending: false })
        .limit(TRASH_LIMIT)
      // Migrarea nerulată: coșul e gol, nu o eroare pe ecran.
      if (error?.code === '42P01' || error?.code === 'PGRST205') return []
      if (error) throw error
      return sortTrash(((data ?? []) as TrashRow[]).map(rowToTrashItem))
    },

    async restoreFromTrash(trashId: string) {
      const { data, error } = await db.rpc('restore_issue', { p_trash_id: trashId })
      if (error?.code === 'PGRST202') throw new Error('Coșul nu e încă activ pe server (lipsește migrarea).')
      // Refuzurile (`HZT0x`) vin cu mesajul românesc din `raise exception`.
      if (error) throw error
      const r = data as { id: string; original_id: string }
      return { id: r.id, originalId: r.original_id }
    },

    async purgeFromTrash(trashId: string) {
      const { error } = await db.rpc('purge_trash', { p_trash_id: trashId })
      if (error?.code === 'PGRST202') throw new Error('Coșul nu e încă activ pe server (lipsește migrarea).')
      if (error) throw error
    },

    async listObstacles(projectId: string) {
      const { data, error } = await db
        .from('obstacles')
        .select('*')
        .eq('project_id', projectId)
        .order('position')
        .order('id')
      if (error) throw error
      const rows = (data ?? []) as ObstacleRow[]
      const ids = rows.map((r) => r.id)
      const depsById: Record<string, string[]> = {}
      if (ids.length) {
        const { data: deps, error: dErr } = await db
          .from('obstacle_deps')
          .select('obstacle_id, depends_on_id')
          .in('obstacle_id', ids)
        if (dErr) throw dErr
        for (const d of deps ?? []) {
          ;(depsById[d.obstacle_id] ??= []).push(d.depends_on_id)
        }
      }
      return rows.map((row) => rowToObstacle(row, depsById))
    },

    async listObstacleLinks(projectId: string): Promise<ObstacleLink[]> {
      // Două interogări secvențiale, nu una: filtrul pe project_id trăiește pe
      // `obstacles`, nu pe `obstacle_issues`, deci trebuie aflate întâi id-urile
      // obstacolelor proiectului — altfel am aduce legăturile TUTUROR
      // proiectelor userului.
      const { data: mine, error: oErr } = await db.from('obstacles').select('id').eq('project_id', projectId)
      if (oErr) throw oErr
      const ids = (mine ?? []).map((r) => r.id)
      if (!ids.length) return []
      const { data, error } = await db.from('obstacle_issues').select('obstacle_id, issue_id').in('obstacle_id', ids)
      if (error) throw error
      return (data ?? []).map((r) => ({ obstacleId: r.obstacle_id, issueId: r.issue_id }))
    },

    async createObstacle(input: NewObstacle) {
      const { data: existing, error: exErr } = await db
        .from('obstacles')
        .select('id, position')
        .eq('project_id', input.projectId)
      if (exErr) throw exErr
      const { data: proj, error: pErr } = await db.from('projects').select('prefix').eq('id', input.projectId).single()
      if (pErr) throw pErr

      const id = nextObstacleId((existing ?? []).map((r) => r.id), proj.prefix)
      // Vârf de apă, nu un count — un `.length` refolosit după o ștergere ar
      // da aceeași poziție unui obstacol supraviețuitor, degradând tăcut
      // ordinea. Aceeași regulă ca `nextObstaclePosition` din localRepository.
      const position = (existing ?? []).reduce((m, o) => Math.max(m, o.position), -1) + 1
      const { error } = await db.from('obstacles').insert({
        id,
        project_id: input.projectId,
        title: input.title,
        detail: input.detail ?? '',
        owner: input.owner ?? '',
        state: input.state ?? 'necunoscut',
        blocking: input.blocking ?? true,
        bypass: input.bypass ?? null,
        evidence: input.evidence ?? 'necunoscut',
        asked_at: input.askedAt ?? null,
        resolved_at: null,
        position,
      })
      if (error) throw error

      if (input.deps?.length) {
        const { error: dErr } = await db
          .from('obstacle_deps')
          .insert(input.deps.map((depends_on_id) => ({ obstacle_id: id, depends_on_id })))
        if (dErr) throw dErr
      }
      if (input.issueIds?.length) {
        const { error: lErr } = await db
          .from('obstacle_issues')
          .insert(input.issueIds.map((issue_id) => ({ obstacle_id: id, issue_id })))
        if (lErr) throw lErr
      }

      const { data: back, error: bErr } = await db.from('obstacles').select('*').eq('id', id).single()
      if (bErr) throw bErr
      return rowToObstacle(back as ObstacleRow, { [id]: input.deps ?? [] })
    },

    async updateObstacle(id: string, patch: Partial<Obstacle>) {
      const row: Record<string, unknown> = {}
      if (patch.title !== undefined) row.title = patch.title
      if (patch.detail !== undefined) row.detail = patch.detail
      if (patch.owner !== undefined) row.owner = patch.owner
      if (patch.blocking !== undefined) row.blocking = patch.blocking
      if (patch.bypass !== undefined) row.bypass = patch.bypass
      if (patch.evidence !== undefined) row.evidence = patch.evidence
      if (patch.askedAt !== undefined) row.asked_at = patch.askedAt
      if (patch.position !== undefined) row.position = patch.position
      if (patch.state !== undefined) {
        row.state = patch.state
        const closed = patch.state === 'depasit' || patch.state === 'ocolit'
        // `resolved_at` e răspunsul la „când s-a depășit" — o rescriere la
        // fiecare salvare transformă o dată într-o minciună. Se citește
        // rândul curent, ca resend-ul aceleiași stări închise să păstreze
        // timestamp-ul, nu doar tranziția în stare închisă să-l pună.
        const { data: cur, error: cErr } = await db.from('obstacles').select('state, resolved_at').eq('id', id).single()
        if (cErr) throw cErr
        const prev = cur as { state: string; resolved_at: string | null } | null
        const wasClosed = prev?.state === 'depasit' || prev?.state === 'ocolit'
        row.resolved_at = closed ? (wasClosed && prev?.resolved_at ? prev.resolved_at : new Date().toISOString()) : null
      }
      if (Object.keys(row).length) {
        const { error } = await db.from('obstacles').update(row).eq('id', id)
        if (error) throw error
      }
      if (patch.deps) {
        const { error: delErr } = await db.from('obstacle_deps').delete().eq('obstacle_id', id)
        if (delErr) throw delErr
        if (patch.deps.length) {
          const { error: insErr } = await db
            .from('obstacle_deps')
            .insert(patch.deps.map((depends_on_id) => ({ obstacle_id: id, depends_on_id })))
          if (insErr) throw insErr
        }
      }
      const { data, error } = await db.from('obstacles').select('*').eq('id', id).single()
      if (error) throw error
      const { data: deps, error: dErr } = await db.from('obstacle_deps').select('depends_on_id').eq('obstacle_id', id)
      if (dErr) throw dErr
      return rowToObstacle(data as ObstacleRow, { [id]: (deps ?? []).map((d) => d.depends_on_id) })
    },

    async deleteObstacle(id: string) {
      // obstacle_issues și obstacle_deps au ON DELETE CASCADE pe ambele capete,
      // deci un singur delete curăță și legăturile, și `deps` celorlalte.
      const { error } = await db.from('obstacles').delete().eq('id', id)
      if (error) throw error
    },

    async setObstacleIssues(obstacleId: string, issueIds: string[]) {
      const { error: delErr } = await db.from('obstacle_issues').delete().eq('obstacle_id', obstacleId)
      if (delErr) throw delErr
      if (!issueIds.length) return
      const { error } = await db
        .from('obstacle_issues')
        .insert(issueIds.map((issue_id) => ({ obstacle_id: obstacleId, issue_id })))
      if (error) throw error
    },

    async setIssueObstacles(issueId: string, obstacleIds: string[]) {
      const { error: delErr } = await db.from('obstacle_issues').delete().eq('issue_id', issueId)
      if (delErr) throw delErr
      if (!obstacleIds.length) return
      const { error } = await db
        .from('obstacle_issues')
        .insert(obstacleIds.map((obstacle_id) => ({ obstacle_id, issue_id: issueId })))
      if (error) throw error
    },

    async listAssignees(): Promise<Assignee[]> {
      const { data, error } = await db.from('assignees').select('*').order('name')
      if (error) throw error
      return (data ?? []).map((a) => ({ id: a.id, name: a.name, userId: a.user_id ?? null }))
    },

    async createAssignee(name: string): Promise<Assignee> {
      const { data, error } = await db.from('assignees').insert({ name }).select('*').single()
      if (error) throw error
      return { id: data.id, name: data.name, userId: data.user_id ?? null }
    },

    async listProjectMembers(projectId: string): Promise<ProjectMember[]> {
      const { data, error } = await db.rpc('project_member_roster', { p_project_id: projectId })
      if (error) throw error
      return (data ?? []).map((r: { user_id: string; email: string | null }) => ({
        userId: r.user_id,
        email: r.email ?? '',
      }))
    },

    async ensureAssigneeForMember(projectId: string, userId: string): Promise<Assignee> {
      const { data, error } = await db.rpc('ensure_project_assignee', {
        p_project_id: projectId,
        p_user_id: userId,
      })
      if (error) throw error
      return { id: data.id, name: data.name, userId: data.user_id ?? null }
    },

    async listEvents(issueId: string): Promise<IssueEvent[]> {
      const { data, error } = await db.from('issue_events').select('*').eq('issue_id', issueId).order('created_at')
      if (error) throw error
      return (data ?? []).map(rowToEvent)
    },

    async postToThread(input: NewThreadPost) {
      const { data, error } = await db.rpc('post_to_thread', {
        p_issue_id: input.issueId,
        p_project_id: input.projectId,
        p_body: input.body ?? '',
        p_handoff: input.handoff ?? false,
        p_to: input.to ?? null,
        p_attachment_ids: input.attachmentIds ?? [],
      })
      if (error) throw error
      // `to_jsonb(i)` citește doar tabela `issues`, deci tichetul întors NU
      // poartă `deps` (ele stau în `dependencies`). Nu inventăm `deps: []` aici
      // — apelantul păstrează deps-ul vechi al tichetului (vezi Task 6).
      return {
        events: (data.events ?? []).map(rowToEvent),
        issue: rowToIssue(data.issue, {}),
      }
    },

    async updateComment(eventId: string, body: string): Promise<IssueEvent> {
      // Doar `body`: grantul de coloană refuză orice altceva, iar `edited_at`
      // îl scrie triggerul. `.single()` pe un rând pe care RLS nu-l lasă
      // (comentariul altcuiva, o pasă) dă PGRST116 — o eroare, nu un succes tăcut.
      const { data, error } = await db
        .from('issue_events')
        .update({ body })
        .eq('id', eventId)
        .eq('kind', 'comment')
        .select('*')
        .single()
      if (error) throw error
      return rowToEvent(data as EventRow)
    },

    async deleteComment(eventId: string): Promise<void> {
      // RLS nu dă eroare pe un rând refuzat, doar nu-l șterge: fără
      // `select` am raporta succes pe comentariul altcuiva.
      const { data, error } = await db
        .from('issue_events')
        .delete()
        .eq('id', eventId)
        .eq('kind', 'comment')
        .select('id')
      if (error) throw error
      if (!data || data.length === 0) throw new Error('Comentariul nu se poate șterge.')
    },

    async markSeen(issueId: string): Promise<void> {
      // Fără `user_id` explicit: coloana are `default auth.uid()` (migrare),
      // deci baza îl completează singură la INSERT. RLS nu suplinește o
      // coloană NOT NULL lipsă — filtrează/validează rânduri, nu completează
      // valori; aici doar refuză orice `user_id` diferit de-al tău.
      const { error } = await db
        .from('issue_seen')
        .upsert({ issue_id: issueId, seen_at: new Date().toISOString() }, { onConflict: 'user_id,issue_id' })
      // 23503 = tichetul nu mai există (șters, sau cu tot proiectul, pe alt
      // dispozitiv). N-ai ce marca: un rând rămas în „Ale mele” sau o vizită
      // din coada offline nu trebuie să arate omului eroarea de cheie străină.
      if (error?.code === '23503') return
      if (error) throw error
    },

    async threadSummary(issueId: string) {
      // Două cereri mici, în paralel: ultimele două evenimente cu numărul
      // exact, și vizita mea. `issue_seen` are RLS pe `user_id = auth.uid()`,
      // deci filtrul pe tichet ajunge — rândul altcuiva nu e vizibil.
      const [ev, seen] = await Promise.all([
        db.from('issue_events').select('*', { count: 'exact' }).eq('issue_id', issueId)
          .order('created_at', { ascending: false }).limit(2),
        db.from('issue_seen').select('seen_at').eq('issue_id', issueId).maybeSingle(),
      ])
      if (ev.error) throw ev.error
      if (seen.error) throw seen.error
      const recent = ((ev.data ?? []) as EventRow[]).map(rowToEvent)
      return {
        count: ev.count ?? recent.length,
        recent,
        seenAt: isoOrNull((seen.data as { seen_at: string } | null)?.seen_at ?? null),
      }
    },

    async threadSummaries(issueIds: string[]) {
      if (!issueIds.length) return {}
      // Toate evenimentele tichetelor cerute: listele inteligente au puține
      // fire (în producție, 3 din 45 de sarcini pe „Azi"), deci asta e mai
      // ieftin decât câte două cereri pe tichet.
      const [ev, seen] = await Promise.all([
        db.from('issue_events').select('*').in('issue_id', issueIds),
        db.from('issue_seen').select('issue_id, seen_at').in('issue_id', issueIds),
      ])
      if (ev.error) throw ev.error
      if (seen.error) throw seen.error
      const visits = Object.fromEntries(((seen.data ?? []) as { issue_id: string; seen_at: string }[])
        .map((r) => [r.issue_id, isoOrNull(r.seen_at)]))
      return summarizeThreads(issueIds, ((ev.data ?? []) as EventRow[]).map(rowToEvent), visits)
    },

    async listInbox(): Promise<InboxRow[]> {
      const { data, error } = await db.from('inbox_rows').select('*').eq('done', false)
      if (error) throw error
      const rows = (data ?? []).map(rowToInboxRow)
      if (rows.length === 0) return rows
      // Creatorul nu e în vedere (`inbox_rows` vede doar firul): o a doua
      // citire, ca să nu cerem o migrare pentru două coloane. Dacă pică, rândul
      // rămâne cum era — cutia nu se pierde pentru un „de la".
      const { data: made, error: mErr } = await db.from('issues')
        .select('id, created_by, created_at').in('id', rows.map((r) => r.issueId))
      if (mErr) return rows
      const by = new Map(((made ?? []) as { id: string; created_by: string | null; created_at: string | null }[]).map((m) => [m.id, m]))
      return rows.map((r) => {
        const m = by.get(r.issueId)
        return m ? { ...r, createdBy: m.created_by ?? null, createdAt: isoOrNull(m.created_at) } : r
      })
    },

    async listPins() {
      const { data, error } = await db.from('pinned_items').select('kind, ref, position').order('position')
      if (error) throw error
      return (data ?? []).map((r) => ({ kind: r.kind as PinKind, ref: r.ref as string, position: r.position as number }))
    },

    async addPin(kind, ref) {
      // Poziția = după ultima: ordinea fixării. `ignoreDuplicates`: o fixare
      // existentă (de pe alt dispozitiv) își păstrează locul, nu sare la coadă.
      const { data: rows, error: rErr } = await db.from('pinned_items').select('kind, ref, position')
      if (rErr) throw rErr
      const pins = (rows ?? []) as Pin[]
      const existing = pins.find((p) => p.kind === kind && p.ref === ref)
      if (existing) return existing
      const pin: Pin = { kind, ref, position: nextPinPosition(pins) }
      // `user_id` nu se trimite: `default auth.uid()` (migrare), ca la `issue_seen`.
      const { error } = await db.from('pinned_items').upsert(pin, { onConflict: 'user_id,kind,ref', ignoreDuplicates: true })
      if (error) throw error
      return pin
    },

    async removePin(kind, ref) {
      const { error } = await db.from('pinned_items').delete().eq('kind', kind).eq('ref', ref)
      if (error) throw error
    },

    async movePins(pins) {
      // Câte un UPDATE pe rând (sunt câteva fixări), nu un upsert: upsertul ar
      // reînvia o fixare desprinsă între timp pe alt dispozitiv.
      const res = await Promise.all(pins.map((p) =>
        db.from('pinned_items').update({ position: p.position }).eq('kind', p.kind).eq('ref', p.ref)))
      const failed = res.find((r) => r.error)
      if (failed?.error) throw failed.error
    },

    async listSavedFilters() {
      const { data, error } = await db.from('saved_filters').select('*').order('position').order('created_at')
      if (error) throw error
      return (data ?? []).map(rowToSavedFilter)
    },

    async createSavedFilter(input) {
      const { data: rows, error: rErr } = await db.from('saved_filters').select('position')
      if (rErr) throw rErr
      const position = (rows ?? []).reduce((m, r) => Math.max(m, r.position as number), -1) + 1
      // `user_id` nu se trimite: `default auth.uid()`.
      const { data, error } = await db
        .from('saved_filters')
        .insert({ name: input.name, icon: input.icon, rules: input.rules, position })
        .select('*')
        .single()
      if (error) throw error
      return rowToSavedFilter(data)
    },

    async updateSavedFilter(id, patch) {
      const row: Record<string, unknown> = {}
      if (patch.name !== undefined) row.name = patch.name
      if (patch.icon !== undefined) row.icon = patch.icon
      if (patch.rules !== undefined) row.rules = patch.rules
      const { data, error } = await db.from('saved_filters').update(row).eq('id', id).select('*').single()
      if (error) throw error
      return rowToSavedFilter(data)
    },

    async deleteSavedFilter(id) {
      // Fixarea pleacă odată cu el: triggerul `saved_filters_unpin`.
      const { error } = await db.from('saved_filters').delete().eq('id', id)
      if (error) throw error
    },
  }
}
