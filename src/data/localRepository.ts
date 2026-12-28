// localStorage-backed repository for credential-free local dev. Seeds the tiny
// example on first run. Mirrors the Supabase backend's behavior.

import { applyIssuePatch } from '../lib/issuePatch'
import { rollPingSeries } from '../lib/pingSeries'
import { buildNewProject, initialWaves } from '../lib/newProject'
import { moveBlock, moveBlockMessage, movedIssue, SAME_PROJECT } from '../lib/moveIssue'
import { withPin, withoutPin, withPositions, type Pin } from '../lib/pins'
import { normalizeRules, type SavedFilter } from '../lib/savedFilters'
import { SEED_ISSUES, SEED_PROJECTS, SEED_THEMES, SEED_WAVES } from '../lib/seed'
import { planRestore, sortTrash, TRASH_DAYS, type LocalTrashEntry, type TrashItem } from '../lib/trash'
import { summarizeThreads } from '../lib/thread'
import type { Assignee, Issue, IssueEvent, InboxRow, Obstacle, ObstacleLink, Project, ProjectMember, Theme, Wave } from '../lib/types'
import {
  themeKey,
  type DueRange,
  type NewIssue,
  type NewObstacle,
  type NewProject,
  type NewThreadPost,
  type Repository,
} from './repository'

/** Exportată: o altă filă / alt panou își reîncarcă datele la evenimentul `storage` pe ea (store.tsx). */
export const LOCAL_DB_KEY = 'horizontal:v2'
const KEY = LOCAL_DB_KEY

/**
 * Un tichet local salvat înainte de `createdAt` n-are de unde să știe când a
 * apărut cu adevărat — la fel ca cele 486 din producție, migrate fără
 * `created_by`/`created_at` reale. Momentul evaluării modulului joacă rolul
 * „orei migrării": un singur moment, stabil pentru toată sesiunea, nu unul
 * recalculat la fiecare `load()`.
 */
const LEGACY_CREATED_AT = new Date().toISOString()

interface DB {
  projects: Project[]
  waves: Wave[]
  themes: Theme[]
  issues: Issue[]
  assignees: Assignee[]
  obstacles: Obstacle[]
  obstacleLinks: ObstacleLink[]
  events: IssueEvent[]
  /** issueId -> ultimul moment în care userul local a văzut firul. */
  seen: Record<string, string>
  /** Fixările din sertar. Local = ale dispozitivului: n-are cont de sincronizat. */
  pins: Pin[]
  filters: SavedFilter[]
  /** Coșul — oglinda lui `issues_trash` (vezi `src/lib/trash.ts`). */
  trash: LocalTrashEntry[]
}

function clone<T>(v: T): T {
  return JSON.parse(JSON.stringify(v))
}

function load(): DB {
  try {
    const raw = localStorage.getItem(KEY)
    if (raw) {
      const db = JSON.parse(raw) as Partial<DB>
      return {
        projects: db.projects ?? [],
        waves: db.waves ?? [],
        themes: db.themes ?? [],
        // Câmpurile adăugate după ce cineva avea deja date în localStorage se
        // completează la citire. Fără asta, un tichet vechi ar avea `dueAt`
        // undefined, iar `dueAt === null` (testul „are scadență") ar fi fals
        // în ambele sensuri.
        // `rollPingSeries`: oglinda cronului `roll_ping_series()` — modul local
        // n-are pg_cron, deci o serie zilnică nebifată trece pe ziua ei următoare
        // la prima citire de după fereastră.
        issues: (db.issues ?? []).map((i) => rollPingSeries({
          ...i,
          urgent: i.urgent ?? false,
          dueAt: i.dueAt ?? null,
          allDay: i.allDay ?? true,
          remindAt: i.remindAt ?? null,
          rrule: i.rrule ?? null,
          pingEvery: i.pingEvery ?? null,
          pinnedAt: i.pinnedAt ?? null,
          createdBy: i.createdBy ?? null,
          createdAt: i.createdAt ?? LEGACY_CREATED_AT,
        }, new Date())),
        assignees: db.assignees ?? [],
        // Adăugate după ce cineva avea deja date în localStorage.
        obstacles: (db.obstacles ?? []).map((o) => ({ ...o, deps: o.deps ?? [] })),
        obstacleLinks: db.obstacleLinks ?? [],
        // Adăugate după ce cineva avea deja date în localStorage — firul.
        events: db.events ?? [],
        seen: db.seen ?? {},
        pins: db.pins ?? [],
        filters: db.filters ?? [],
        trash: db.trash ?? [],
      }
    }
  } catch {
    /* fall through to seed */
  }
  const seeded: DB = {
    projects: clone(SEED_PROJECTS),
    waves: clone(SEED_WAVES),
    themes: clone(SEED_THEMES),
    issues: clone(SEED_ISSUES),
    assignees: [],
    obstacles: [],
    obstacleLinks: [],
    events: [],
    seen: {},
    pins: [],
    filters: [],
    trash: [],
  }
  save(seeded)
  return seeded
}

function save(db: DB): void {
  localStorage.setItem(KEY, JSON.stringify(db))
}

/** Next free issue id for a project, e.g. TUR-09. Numerele din coș sunt
 *  ocupate și ele, ca `project_issue_ids` pe server. */
function nextIssueId(db: DB, project: Project): string {
  const max = [
    ...db.issues.filter((i) => i.projectId === project.id).map((i) => i.id),
    ...db.trash.filter((t) => t.projectId === project.id).map((t) => t.issue.id),
  ]
    .map((id) => Number(id.slice(project.prefix.length + 1)))
    .filter((n) => Number.isFinite(n))
    .reduce((a, b) => Math.max(a, b), 0)
  return `${project.prefix}-${String(max + 1).padStart(2, '0')}`
}

/** Next free obstacle id for a project, e.g. MCP-O01. Același tipar ca la
 *  tichete, cu „O" ca să nu se confunde niciodată un obstacol cu un tichet. */
function nextObstacleId(db: DB, project: Project): string {
  const pre = `${project.prefix}-O`
  const max = db.obstacles
    .filter((o) => o.projectId === project.id)
    .map((o) => Number(o.id.slice(pre.length)))
    .filter((n) => Number.isFinite(n))
    .reduce((a, b) => Math.max(a, b), 0)
  return `${pre}${String(max + 1).padStart(2, '0')}`
}

/**
 * Vârf de apă, nu un count: `listObstacles` și `blockedBy` (`src/lib/obstacles.ts`)
 * sortează pe `position` ca cheie PRIMARĂ, iar `|| id.localeCompare` e doar
 * pentru egalități reale. Un `.length` refolosit după o ștergere ar da aceeași
 * poziție unui obstacol supraviețuitor, degradând tăcut ordinea la un compare
 * lexicografic de id.
 */
function nextObstaclePosition(db: DB, projectId: string): number {
  const max = db.obstacles
    .filter((o) => o.projectId === projectId)
    .reduce((m, o) => Math.max(m, o.position), -1)
  return max + 1
}

/** Câte zile stă în coș, în milisecunde — `purge_expired_trash` pe server. */
const TRASH_MS = TRASH_DAYS * 86_400_000

const trashId = () =>
  typeof crypto !== 'undefined' && 'randomUUID' in crypto ? crypto.randomUUID() : `t-${Date.now()}-${Math.random().toString(36).slice(2)}`

/**
 * Removes issues by id and strips them from every other issue's `deps`. Ca
 * triggerul `issues_trash`: fiecare tichet intră întâi în coș, cu muchiile în
 * ambele sensuri, obstacolele, firul și vizita — poza se face ÎNAINTE de orice
 * ștergere, deci și la o ștergere de mai multe deodată.
 */
function deleteIssuesImpl(db: DB, ids: string[]): void {
  if (ids.length === 0) return
  const gone = new Set(ids)
  const at = new Date().toISOString()
  for (const issue of db.issues.filter((i) => gone.has(i.id))) {
    db.trash.push({
      id: trashId(),
      issueId: issue.id,
      projectId: issue.projectId,
      title: issue.title,
      deletedAt: at,
      deletedBy: null,
      deletedByName: null,
      issue: clone(issue),
      dependents: db.issues.filter((i) => i.deps?.includes(issue.id)).map((i) => i.id),
      obstacleIds: db.obstacleLinks.filter((l) => l.issueId === issue.id).map((l) => l.obstacleId),
      events: (db.events ?? []).filter((e) => e.issueId === issue.id),
      seenAt: db.seen?.[issue.id] ?? null,
    })
  }
  db.events = (db.events ?? []).filter((e) => !gone.has(e.issueId))
  for (const id of ids) delete db.seen?.[id]
  db.issues = db.issues
    .filter((i) => !gone.has(i.id))
    .map((i) => (i.deps?.some((d) => gone.has(d)) ? { ...i, deps: i.deps.filter((d) => !gone.has(d)) } : i))
  db.obstacleLinks = db.obstacleLinks.filter((l) => !gone.has(l.issueId))
  save(db)
}

export function createLocalRepository(): Repository {
  return {
    async listProjects() {
      return clone(load().projects)
    },

    async createProject(input: NewProject) {
      const db = load()
      const project = buildNewProject(input)
      db.projects.push(project)
      db.waves.push(...initialWaves(project.id))
      save(db)
      return clone(project)
    },

    async updateProject(id, patch) {
      const db = load()
      const project = db.projects.find((p) => p.id === id)
      if (!project) throw new Error(`Unknown project ${id}`)
      Object.assign(project, patch)
      save(db)
      return clone(project)
    },

    async deleteProject(id) {
      const db = load()
      db.projects = db.projects.filter((p) => p.id !== id)
      db.waves = db.waves.filter((w) => w.projectId !== id)
      db.themes = db.themes.filter((t) => t.projectId !== id)
      db.issues = db.issues.filter((i) => i.projectId !== id)
      db.trash = db.trash.filter((t) => t.projectId !== id)
      const goneObstacles = new Set(db.obstacles.filter((o) => o.projectId === id).map((o) => o.id))
      db.obstacles = db.obstacles.filter((o) => o.projectId !== id)
      db.obstacleLinks = db.obstacleLinks.filter((l) => !goneObstacles.has(l.obstacleId))
      save(db)
    },

    async listWaves(projectId: string) {
      return clone(
        load()
          .waves.filter((w) => w.projectId === projectId)
          .sort((a, b) => a.position - b.position)
          // Modul local are „coloana" mereu: arhivarea se oferă (și `test:nav` o vede).
          .map((w) => ({ ...w, archivedAt: w.archivedAt ?? null })),
      )
    },

    async createWave(projectId: string, name: string, label = '', at?: number) {
      const db = load()
      const existing = db.waves.filter((w) => w.projectId === projectId)
      const number = existing.reduce((m, w) => Math.max(m, w.number), 0) + 1
      const position = at ?? existing.reduce((m, w) => Math.max(m, w.position), -1) + 1
      const wave: Wave = { projectId, number, name, label, position }
      db.waves.push(wave)
      save(db)
      return clone(wave)
    },

    async updateWave(projectId, number, patch) {
      const db = load()
      const wave = db.waves.find((w) => w.projectId === projectId && w.number === number)
      if (!wave) throw new Error(`Unknown wave ${projectId}/${number}`)
      Object.assign(wave, patch)
      save(db)
      return clone({ ...wave, archivedAt: wave.archivedAt ?? null })
    },

    async deleteWave(projectId, number) {
      if (number === 0) throw new Error('The Scratchpad wave cannot be deleted')
      const db = load()
      db.waves = db.waves.filter((w) => !(w.projectId === projectId && w.number === number))
      save(db)
    },

    async listThemes(projectId: string) {
      return clone(load().themes.filter((t) => t.projectId === projectId))
    },

    async createTheme(projectId: string, name: string, color: string) {
      const db = load()
      const existing = db.themes.filter((t) => t.projectId === projectId).map((t) => t.key)
      const theme: Theme = { projectId, key: themeKey(name, existing), name, color }
      db.themes.push(theme)
      save(db)
      return clone(theme)
    },

    async updateTheme(projectId, key, patch) {
      const db = load()
      const theme = db.themes.find((t) => t.projectId === projectId && t.key === key)
      if (!theme) throw new Error(`Unknown theme ${projectId}/${key}`)
      Object.assign(theme, patch)
      save(db)
      return clone(theme)
    },

    async deleteTheme(projectId, key) {
      const db = load()
      db.themes = db.themes.filter((t) => !(t.projectId === projectId && t.key === key))
      db.issues = db.issues.map((i) =>
        i.projectId === projectId && i.theme === key ? { ...i, theme: '' } : i,
      )
      save(db)
    },

    async listIssues(projectId: string) {
      return clone(load().issues.filter((i) => i.projectId === projectId))
    },

    async listDueIssues({ to, doneFrom }: DueRange) {
      // Comparăm timpi, nu string-uri: Supabase întoarce `+00:00` iar
      // `toISOString()` produce `.000Z`, deci un `<` pe text ar minți. Backend-ul
      // Supabase face aceeași comparație în Postgres — asta e paritatea.
      const toT = Date.parse(to)
      const doneT = Date.parse(doneFrom)
      return clone(
        load().issues.filter((i) => {
          if (!i.dueAt) return false
          const t = Date.parse(i.dueAt)
          if (!(t < toT)) return false
          return !i.done || t >= doneT
        }),
      )
    },

    async createIssue(input: NewIssue) {
      const db = load()
      const project = db.projects.find((p) => p.id === input.projectId)
      if (!project) throw new Error(`Unknown project ${input.projectId}`)
      const issue: Issue = {
        id: nextIssueId(db, project),
        projectId: input.projectId,
        title: input.title,
        desc: input.desc ?? '',
        theme: input.theme ?? '',
        wave: input.wave ?? project.currentWave,
        deps: input.deps ?? [],
        done: false,
        selectors: [],
        scenarios: [],
        assigneeId: input.assigneeId ?? null,
        // Backendul local n-are conturi, deci n-are cine să fie „creatorul":
        // la fel ca autorul unui comentariu (`'local'`, în `postToThread` de
        // mai jos) și ca `myAssigneeId` (mereu null în modul local), rămâne
        // fără identitate — consecvent, nu un rest uitat.
        createdBy: null,
        createdAt: new Date().toISOString(),
        urgent: input.urgent ?? false,
        dueAt: input.dueAt ?? null,
        allDay: input.allDay ?? true,
        remindAt: input.remindAt ?? null,
        rrule: input.rrule ?? null,
        pingEvery: input.pingEvery ?? null,
        pinnedAt: null,
      }
      db.issues.push(issue)
      save(db)
      return clone(issue)
    },

    async updateIssue(id: string, patch: Partial<Issue>) {
      const db = load()
      const idx = db.issues.findIndex((i) => i.id === id)
      if (idx === -1) throw new Error(`Unknown issue ${id}`)
      // Oglinda trigger-ului de recurență trăiește în `applyIssuePatch` — vezi
      // comentariul de acolo. Ce e în `supabase/migration-recurrence.sql` e legea.
      // `reminder_sent_at` n-are ce oglindi aici: e o coloană de server, nu există
      // în `Issue`, iar modul local n-are nici cron, nici trimițător.
      db.issues[idx] = applyIssuePatch(db.issues[idx], patch, new Date())
      save(db)
      return clone(db.issues[idx])
    },

    async deleteIssue(id: string) {
      deleteIssuesImpl(load(), [id])
    },

    // Fără attachment-uri: n-au sens în modul local seeded, iar `Attachments`
    // nu se randează acolo.
    async deleteIssues(ids: string[]) {
      deleteIssuesImpl(load(), ids)
    },

    // Aceleași reguli ca `move_issue` (SQL), mai puțin dreptul: modul local
    // n-are conturi, deci nici membri — totul e al tău, iar persoana rămâne.
    async moveIssue(id: string, targetProjectId: string) {
      const db = load()
      const cur = db.issues.find((i) => i.id === id)
      if (!cur) throw new Error(`Tichetul ${id} nu există.`)
      const target = db.projects.find((p) => p.id === targetProjectId)
      if (!target) throw new Error('Proiectul țintă nu există.')
      if (cur.projectId === targetProjectId) throw new Error(SAME_PROJECT(target.name))
      const block = moveBlock(cur, db.issues, db.obstacleLinks)
      if (block) throw new Error(moveBlockMessage(id, block))
      // ID-ul e unic în toată baza, nu doar în proiect: unul rămas cu același
      // prefix în alt proiect ar ciocni — numărul sare mai departe, ca
      // reîncercarea de la 23505 din SQL.
      const taken = db.issues.filter((i) => i.projectId === targetProjectId).map((i) => i.id)
      let moved = movedIssue(cur, target, taken, true)
      while (db.issues.some((i) => i.id === moved.id)) moved = movedIssue(cur, target, [...taken, moved.id], true)
      db.issues = db.issues.map((i) => (i.id === id ? moved : i))
      db.events = (db.events ?? []).map((e) => (e.issueId === id ? { ...e, issueId: moved.id, projectId: targetProjectId } : e))
      if (db.seen?.[id]) {
        db.seen = { ...db.seen, [moved.id]: db.seen[id] }
        delete db.seen[id]
      }
      save(db)
      return clone(moved)
    },

    async listTrash() {
      const db = load()
      // Expirarea (pe server: cronul `purge-trash`) se face la citire.
      const now = Date.now()
      const live = db.trash.filter((t) => now - Date.parse(t.deletedAt) < TRASH_MS)
      if (live.length !== db.trash.length) { db.trash = live; save(db) }
      const rows: TrashItem[] = live.map(({ id, issueId, projectId, title, deletedAt, deletedBy, deletedByName }) =>
        ({ id, issueId, projectId, title, deletedAt, deletedBy, deletedByName }))
      return sortTrash(rows)
    },

    async restoreFromTrash(trashId: string) {
      const db = load()
      const entry = db.trash.find((t) => t.id === trashId)
      if (!entry) throw new Error('Tichetul nu mai e în coș.')
      const project = db.projects.find((p) => p.id === entry.projectId)
      if (!project) throw new Error('Tichetul nu mai e în coș.')
      const plan = planRestore(entry, {
        project,
        issues: db.issues,
        waves: db.waves.filter((w) => w.projectId === project.id).map((w) => w.number),
        themes: db.themes.filter((t) => t.projectId === project.id).map((t) => t.key),
        obstacleIds: db.obstacles.map((o) => o.id),
      })
      const id = plan.issue.id
      db.issues.push(plan.issue)
      const dependents = new Set(plan.dependents)
      db.issues = db.issues.map((i) => (dependents.has(i.id) && !i.deps.includes(id) ? { ...i, deps: [...i.deps, id] } : i))
      for (const o of plan.obstacleIds) db.obstacleLinks.push({ obstacleId: o, issueId: id })
      db.events = [...(db.events ?? []), ...entry.events.map((e) => ({ ...e, issueId: id }))]
      if (entry.seenAt) db.seen = { ...db.seen, [id]: entry.seenAt }
      db.trash = db.trash.filter((t) => t.id !== trashId)
      save(db)
      return { id, originalId: entry.issueId }
    },

    async purgeFromTrash(trashId: string) {
      const db = load()
      db.trash = db.trash.filter((t) => t.id !== trashId)
      save(db)
    },

    async listObstacles(projectId: string) {
      return clone(
        load()
          .obstacles.filter((o) => o.projectId === projectId)
          .sort((a, b) => a.position - b.position || a.id.localeCompare(b.id)),
      )
    },

    async listObstacleLinks(projectId: string) {
      const db = load()
      const mine = new Set(db.obstacles.filter((o) => o.projectId === projectId).map((o) => o.id))
      return clone(db.obstacleLinks.filter((l) => mine.has(l.obstacleId)))
    },

    async createObstacle(input: NewObstacle) {
      const db = load()
      const project = db.projects.find((p) => p.id === input.projectId)
      if (!project) throw new Error(`Unknown project ${input.projectId}`)
      const obstacle: Obstacle = {
        id: nextObstacleId(db, project),
        projectId: input.projectId,
        title: input.title,
        detail: input.detail ?? '',
        owner: input.owner ?? '',
        state: input.state ?? 'necunoscut',
        blocking: input.blocking ?? true,
        bypass: input.bypass ?? null,
        evidence: input.evidence ?? 'necunoscut',
        askedAt: input.askedAt ?? null,
        resolvedAt: null,
        deps: input.deps ?? [],
        position: nextObstaclePosition(db, input.projectId),
      }
      db.obstacles.push(obstacle)
      for (const issueId of input.issueIds ?? []) {
        db.obstacleLinks.push({ obstacleId: obstacle.id, issueId })
      }
      save(db)
      return clone(obstacle)
    },

    async updateObstacle(id: string, patch: Partial<Obstacle>) {
      const db = load()
      const o = db.obstacles.find((x) => x.id === id)
      if (!o) throw new Error(`Unknown obstacle ${id}`)
      // `id`, `projectId` și `resolvedAt` nu se preiau din patch: repository-ul
      // e singurul loc prin care trece orice apelant, deci e singurul loc unde
      // invarianta „resolvedAt derivă din state, nu se trimite" poate ține.
      const { id: _id, projectId: _projectId, resolvedAt: _resolvedAt, ...safePatch } = patch
      Object.assign(o, safePatch)
      if (patch.state !== undefined) {
        const closed = patch.state === 'depasit' || patch.state === 'ocolit'
        o.resolvedAt = closed ? (o.resolvedAt ?? new Date().toISOString()) : null
      }
      save(db)
      return clone(o)
    },

    async deleteObstacle(id: string) {
      const db = load()
      db.obstacles = db.obstacles
        .filter((o) => o.id !== id)
        .map((o) => (o.deps.includes(id) ? { ...o, deps: o.deps.filter((d) => d !== id) } : o))
      db.obstacleLinks = db.obstacleLinks.filter((l) => l.obstacleId !== id)
      save(db)
    },

    async setObstacleIssues(obstacleId: string, issueIds: string[]) {
      const db = load()
      db.obstacleLinks = db.obstacleLinks.filter((l) => l.obstacleId !== obstacleId)
      for (const issueId of issueIds) db.obstacleLinks.push({ obstacleId, issueId })
      save(db)
    },

    async setIssueObstacles(issueId: string, obstacleIds: string[]) {
      const db = load()
      db.obstacleLinks = db.obstacleLinks.filter((l) => l.issueId !== issueId)
      for (const obstacleId of obstacleIds) db.obstacleLinks.push({ obstacleId, issueId })
      save(db)
    },

    async listAssignees() {
      return clone(load().assignees)
    },

    async createAssignee(name: string) {
      const db = load()
      const assignee: Assignee = { id: crypto.randomUUID(), name, userId: null }
      db.assignees.push(assignee)
      save(db)
      return clone(assignee)
    },

    async listProjectMembers(): Promise<ProjectMember[]> {
      // Modul local n-are conturi/proiecte multi-user (vezi comentariul de
      // sus al fișierului) — bucata de conturi din selector rămâne goală,
      // numele libere din `assignees` tot apar.
      return []
    },

    async ensureAssigneeForMember(_projectId: string, userId: string): Promise<Assignee> {
      const db = load()
      const existing = db.assignees.find((a) => a.userId === userId)
      if (existing) return clone(existing)
      const assignee: Assignee = { id: crypto.randomUUID(), name: userId, userId }
      db.assignees.push(assignee)
      save(db)
      return clone(assignee)
    },

    async listEvents(issueId: string) {
      return clone(load().events ?? [])
        .filter((e) => e.issueId === issueId)
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))
    },

    async postToThread(input: NewThreadPost) {
      const db = load()
      const issue = db.issues.find((i) => i.id === input.issueId)
      if (!issue) throw new Error(`tichet inexistent: ${input.issueId}`)
      const body = (input.body ?? '').trim()
      const out: IssueEvent[] = []
      const at = new Date().toISOString()
      const base = {
        issueId: input.issueId,
        projectId: input.projectId,
        authorId: 'local',
        createdAt: at,
        editedAt: null,
      }
      if (body) {
        out.push({
          ...base,
          id: crypto.randomUUID(),
          kind: 'comment',
          body,
          handoffFrom: null,
          handoffTo: null,
        })
      }
      const to = input.to ?? null
      if (input.handoff && issue.assigneeId !== to) {
        out.push({
          ...base,
          id: crypto.randomUUID(),
          kind: 'handoff',
          body: '',
          handoffFrom: issue.assigneeId,
          handoffTo: to,
        })
        issue.assigneeId = to
      }
      db.events = [...(db.events ?? []), ...out]
      db.seen = { ...(db.seen ?? {}), [input.issueId]: at }
      save(db)
      return clone({ events: out, issue })
    },

    async updateComment(eventId: string, body: string) {
      const db = load()
      const ev = (db.events ?? []).find((e) => e.id === eventId)
      if (!ev) throw new Error(`comentariu inexistent: ${eventId}`)
      if (ev.kind !== 'comment') throw new Error('o pasă nu se editează')
      // Oglinda gărzii din bază: `edited_at` se mișcă doar dacă textul chiar s-a schimbat.
      if (ev.body !== body) {
        ev.body = body
        ev.editedAt = new Date().toISOString()
        save(db)
      }
      return clone(ev)
    },

    async deleteComment(eventId: string) {
      const db = load()
      const ev = (db.events ?? []).find((e) => e.id === eventId)
      if (!ev) throw new Error(`comentariu inexistent: ${eventId}`)
      if (ev.kind !== 'comment') throw new Error('o pasă nu se șterge')
      db.events = (db.events ?? []).filter((e) => e.id !== eventId)
      save(db)
    },

    async listClosedIssues() {
      return clone(load().issues.filter((i) => i.done))
    },

    async countDoneByProject() {
      const out: Record<string, number> = {}
      for (const i of load().issues) if (i.done) out[i.projectId] = (out[i.projectId] ?? 0) + 1
      return out
    },

    async listOpenIssues() {
      return clone(load().issues.filter((i) => !i.done))
    },

    async listPins() {
      return clone(load().pins)
    },

    async addPin(kind, ref) {
      const db = load()
      db.pins = withPin(db.pins, kind, ref)
      save(db)
      return clone(db.pins.find((p) => p.kind === kind && p.ref === ref)!)
    },

    async removePin(kind, ref) {
      const db = load()
      db.pins = withoutPin(db.pins, kind, ref)
      save(db)
    },

    async movePins(pins) {
      const db = load()
      db.pins = withPositions(db.pins, pins)
      save(db)
    },

    async listSavedFilters() {
      return clone([...load().filters].sort((a, b) => a.position - b.position))
    },

    async createSavedFilter(input) {
      const db = load()
      const f: SavedFilter = {
        id: `f-${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 7)}`,
        name: input.name,
        icon: input.icon,
        rules: normalizeRules(input.rules),
        position: db.filters.reduce((m, x) => Math.max(m, x.position), -1) + 1,
      }
      db.filters.push(f)
      save(db)
      return clone(f)
    },

    async updateSavedFilter(id, patch) {
      const db = load()
      const f = db.filters.find((x) => x.id === id)
      if (!f) throw new Error('Filtrul nu mai există.')
      if (patch.name !== undefined) f.name = patch.name
      if (patch.icon !== undefined) f.icon = patch.icon
      if (patch.rules !== undefined) f.rules = normalizeRules(patch.rules)
      save(db)
      return clone(f)
    },

    async deleteSavedFilter(id) {
      const db = load()
      db.filters = db.filters.filter((x) => x.id !== id)
      // Ca triggerul din bază: fixarea pleacă odată cu filtrul.
      db.pins = withoutPin(db.pins, 'filter', id)
      save(db)
    },

    async markSeen(issueId: string) {
      const db = load()
      db.seen = { ...(db.seen ?? {}), [issueId]: new Date().toISOString() }
      save(db)
    },

    async threadSummary(issueId: string) {
      const db = load()
      return clone(summarizeThreads([issueId], db.events ?? [], db.seen ?? {})[issueId])
    },

    async threadSummaries(issueIds: string[]) {
      const db = load()
      return clone(summarizeThreads(issueIds, db.events ?? [], db.seen ?? {}))
    },

    async listInbox() {
      const db = load()
      const events = db.events ?? []
      const seen = db.seen ?? {}
      return clone(
        db.issues
          .filter((i) => i.assigneeId)
          .map((i): InboxRow => {
            const mine = events.filter((e) => e.issueId === i.id)
            const foreign = mine.filter((e) => e.authorId !== 'local')
            const last = mine[mine.length - 1]
            const lastForeign = foreign[foreign.length - 1]
            return {
              issueId: i.id,
              projectId: i.projectId,
              title: i.title,
              done: i.done,
              assigneeId: i.assigneeId,
              lastEventAt: last?.createdAt ?? null,
              lastForeignAt: lastForeign?.createdAt ?? null,
              lastForeignAuthor: lastForeign?.authorId ?? null,
              seenAt: seen[i.id] ?? null,
              createdBy: i.createdBy ?? null,
              createdAt: i.createdAt ?? null,
            }
          }),
      )
    },
  }
}
