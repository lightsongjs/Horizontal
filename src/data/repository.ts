// Storage-agnostic data access. The app talks only to this interface; the
// concrete backend (local or Supabase) is chosen in ./index.ts by env.

import type { Assignee, Issue, IssueEvent, InboxRow, Obstacle, ObstacleLink, Project, ProjectMember, Theme, Wave } from '../lib/types'
import type { Pin, PinKind } from '../lib/pins'
import type { ThreadSummary } from '../lib/thread'
import type { FilterIcon, FilterRules, SavedFilter } from '../lib/savedFilters'
import type { RestoreResult, TrashItem } from '../lib/trash'

export interface NewProject {
  name: string
  description: string
  prefix: string
  accent?: string
  type?: 'personal' | 'work'
}

export interface NewIssue {
  projectId: string
  title: string
  desc?: string
  theme?: string
  wave?: number
  deps?: string[]
  selectors?: string[]
  scenarios?: { text: string; kind: string }[]
  assigneeId?: string | null
  urgent?: boolean
  dueAt?: string | null
  allDay?: boolean
  remindAt?: string | null
  rrule?: string | null
  /** Serie de mementouri: pasul în minute (`Issue.pingEvery`). */
  pingEvery?: number | null
}

export interface NewThreadPost {
  issueId: string
  projectId: string
  body?: string
  /**
   * `false` = doar comentariu. `true` = mută tichetul la `to`.
   * Separat de `to` fiindcă `to: null` e o valoare REALĂ — „către nimeni",
   * adică iau tichetul înapoi la creator. Un singur câmp n-ar putea exprima
   * trei stări.
   */
  handoff?: boolean
  to?: string | null
  /** Atașamente deja urcate, care se leagă de comentariul nou-creat. */
  attachmentIds?: string[]
}

export interface NewSavedFilter {
  name: string
  icon: FilterIcon
  rules: FilterRules
}

export interface NewObstacle {
  projectId: string
  title: string
  detail?: string
  owner?: string
  state?: Obstacle['state']
  blocking?: boolean
  bypass?: string | null
  evidence?: Obstacle['evidence']
  askedAt?: string | null
  deps?: string[]
  /** Tichetele blocate, legate la creare. */
  issueIds?: string[]
}

/**
 * Fereastra cerută de listele inteligente. `to` e limita superioară, exclusivă.
 *
 * Nefinalizatele vin **fără limită în jos**: o restanță de acum o lună e tot o
 * problemă de azi. Cele bifate vin numai de la `doneFrom` încolo — altfel
 * „Terminate azi" ar trage după el tot istoricul, care crește la infinit.
 */
export interface DueRange {
  to: string
  doneFrom: string
}

export interface Repository {
  listProjects(): Promise<Project[]>
  /** Creates the project with its Scratchpad (0) and „Backlog" (1) waves. */
  createProject(input: NewProject): Promise<Project>
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'accent' | 'type' | 'remindersOnly'>>): Promise<Project>
  /** Deletes the project and all its waves, themes, and issues. */
  deleteProject(id: string): Promise<void>

  listWaves(projectId: string): Promise<Wave[]>
  /** `position` lipsă = ultimul loc; dată = locul ales (un sprint cu dată, `lib/sprints`). */
  createWave(projectId: string, name: string, label?: string, position?: number): Promise<Wave>
  updateWave(projectId: string, number: number, patch: Partial<Pick<Wave, 'name' | 'label' | 'position' | 'archivedAt'>>): Promise<Wave>
  deleteWave(projectId: string, number: number): Promise<void>

  listThemes(projectId: string): Promise<Theme[]>
  createTheme(projectId: string, name: string, color: string): Promise<Theme>
  updateTheme(projectId: string, key: string, patch: Partial<Pick<Theme, 'name' | 'color'>>): Promise<Theme>
  /** Deletes the theme and clears it from any issue referencing it. */
  deleteTheme(projectId: string, key: string): Promise<void>

  listIssues(projectId: string): Promise<Issue[]>
  /**
   * Tichete cu scadență din TOATE proiectele — singura interogare a aplicației
   * care taie transversal proiectele. Vezi `DueRange` pentru regula ferestrei.
   */
  listDueIssues(range: DueRange): Promise<Issue[]>
  /**
   * Tichetele NEBIFATE din toate proiectele accesibile. Hrănește numerele din
   * sertar (tichete deschise pe proiect) și filtrele salvate, care taie
   * transversal și tichetele FĂRĂ scadență — `listDueIssues` nu le vede.
   */
  listOpenIssues(): Promise<Issue[]>
  /**
   * Tichetele BIFATE din toate proiectele, cele mai noi întâi, plafonate —
   * doar pentru căutarea cu „și închise". Fără dependențe (`deps: []`): un
   * rezultat de căutare doar se deschide, iar deschiderea încarcă proiectul.
   */
  listClosedIssues(): Promise<Issue[]>
  /** Câte tichete bifate are fiecare proiect — pentru cerculețul de progres. */
  countDoneByProject(): Promise<Record<string, number>>
  createIssue(input: NewIssue): Promise<Issue>
  updateIssue(id: string, patch: Partial<Issue>): Promise<Issue>
  /** Deletes the issue and any dependency edges referencing it. */
  deleteIssue(id: string): Promise<void>
  /**
   * Bulk delete. On the Supabase backend this is three round trips total, not
   * three per issue — and unlike `Promise.all(ids.map(deleteIssue))` it cannot
   * half-succeed and leave the caller with a partial delete plus an error.
   */
  deleteIssues(ids: string[]): Promise<void>
  /**
   * Mută tichetul în alt proiect, cu NUMĂR NOU în proiectul țintă
   * (`HZ-12` → `APO-07`), și îl întoarce așa cum e acum. Firul, fișierele și
   * vizitele îl urmează; valul devine cel activ al țintei, tema se golește.
   * Refuză (aruncă, cu mesaj de arătat omului) un tichet cu dependențe în orice
   * sens, legat de un obstacol, provizoriu, sau fără drept de scriere pe sursă
   * ȘI pe țintă. Pe Supabase e o singură funcție, `move_issue`
   * (`supabase/migration-move-issue.sql`); regulile clientului sunt în
   * `src/lib/moveIssue.ts`.
   */
  moveIssue(id: string, targetProjectId: string): Promise<Issue>
  /**
   * Coșul: tichetele șterse din proiectele la care am acces, cele mai noi
   * întâi. Pe Supabase le pune acolo triggerul de ștergere
   * (`supabase/migration-trash.sql`), deci `deleteIssue(s)` nu se schimbă.
   * Regulile și textele: `src/lib/trash.ts`.
   */
  listTrash(): Promise<TrashItem[]>
  /**
   * Pune tichetul la loc, cu firul, fișierele, vizitele, obstacolele și
   * dependențele care încă au cu cine. Număr nou dacă cel vechi a fost
   * refolosit între timp. Aruncă (mesaj de arătat) fără drept de scriere.
   */
  restoreFromTrash(trashId: string): Promise<RestoreResult>
  /** „Șterge definitiv": iese din coș, iar pozele din bucket. */
  purgeFromTrash(trashId: string): Promise<void>

  listObstacles(projectId: string): Promise<Obstacle[]>
  /** Muchiile obstacol → tichet ale proiectului. Separat de obstacole ca să
   *  poată fi încărcate într-un singur round trip, ca `dependencies`. */
  listObstacleLinks(projectId: string): Promise<ObstacleLink[]>
  createObstacle(input: NewObstacle): Promise<Obstacle>
  /**
   * `resolvedAt` NU se trimite de apelant: se pune automat la trecerea în
   * `depasit`/`ocolit` și se șterge la ieșire. Altfel fiecare loc care schimbă
   * starea ar trebui să-și amintească să-l seteze, iar unul l-ar uita.
   */
  updateObstacle(id: string, patch: Partial<Obstacle>): Promise<Obstacle>
  /** Șterge obstacolul, legăturile lui la tichete, și îl scoate din `deps`
   *  celorlalte obstacole. */
  deleteObstacle(id: string): Promise<void>
  /** Înlocuiește complet setul de tichete blocate de un obstacol. */
  setObstacleIssues(obstacleId: string, issueIds: string[]): Promise<void>
  /** Înlocuiește complet setul de obstacole ale unui tichet. */
  setIssueObstacles(issueId: string, obstacleIds: string[]): Promise<void>

  listAssignees(): Promise<Assignee[]>
  createAssignee(name: string): Promise<Assignee>
  /**
   * Conturile cu acces la proiect (membri + admin), pentru selectoarele
   * „către…"/„Assigned to" — vezi `src/lib/assigneeOptions.ts`. Fără emailuri
   * din alte proiecte: RPC-ul refuză dacă apelantul n-are el însuși acces.
   */
  listProjectMembers(projectId: string): Promise<ProjectMember[]>
  /**
   * Creează (sau găsește) rândul din `assignees` al unui membru la prima lui
   * alegere ca destinatar/assignee. Aruncă dacă țintă sau apelant n-au acces
   * la proiect — vezi `ensure_project_assignee` din
   * `migration-members-visible.sql`.
   */
  ensureAssigneeForMember(projectId: string, userId: string): Promise<Assignee>

  /** Firul unui tichet, cronologic. Per tichet, ca listObstacleLinks — un
   *  proiect vechi are mii de evenimente și nimeni nu le vede pe toate. */
  listEvents(issueId: string): Promise<IssueEvent[]>
  /** Comentariul ȘI pasa, într-o singură scriere. Trei apeluri separate pot
   *  reuși pe jumătate: comentariul scris, tichetul rămas la tine. */
  postToThread(input: NewThreadPost): Promise<{ events: IssueEvent[]; issue: Issue }>
  /** Rescrie corpul unui comentariu PROPRIU. `edited_at` îl pune baza (garda
   *  `issue_events_guard`), nu clientul — grantul e doar pe `body`. O pasă nu
   *  se editează: baza o refuză, iar interfața nu oferă creionul. */
  updateComment(eventId: string, body: string): Promise<IssueEvent>
  /** Șterge un comentariu: al meu sau, ca admin, al oricui (politica
   *  `events_delete`). O pasă nu se șterge. Fișierele lui rămân pe tichet
   *  (`event_id` → null) — apelantul le șterge, dacă vrea. */
  deleteComment(eventId: string): Promise<void>
  markSeen(issueId: string): Promise<void>
  /**
   * Ce arată foaia de telefon despre fir fără să-l încarce: numărul de
   * evenimente, ultimele două (o pasă cu mesaj sunt două rânduri cu același
   * moment) și vizita mea. Vezi `threadRowState` din `src/lib/thread.ts`.
   */
  threadSummary(issueId: string): Promise<ThreadSummary>
  /**
   * Același rezumat pentru mai multe tichete, în două cereri în total — foaia
   * se deschide apoi cu rândul firului deja la locul lui, fără să împingă
   * descrierea în jos (`src/data/sheetPrefetch.ts`). Cheie = ID-ul cerut.
   */
  threadSummaries(issueIds: string[]): Promise<Record<string, ThreadSummary>>
  /** Cutia de pase: transversal pe proiecte, ca listDueIssues. */
  listInbox(): Promise<InboxRow[]>
  /**
   * Fixările din sertar, ale contului (nu ale dispozitivului): fixezi pe
   * telefon, vezi fixat pe laptop. Vezi `src/lib/pins.ts`.
   */
  listPins(): Promise<Pin[]>
  /** Idempotent: o fixare existentă rămâne pe locul ei. */
  addPin(kind: PinKind, ref: string): Promise<Pin>
  removePin(kind: PinKind, ref: string): Promise<void>
  /**
   * Ordinea trasă de mână: pune pozițiile date (`movePin`). Numai UPDATE —
   * o fixare scoasă între timp pe alt dispozitiv nu reînvie.
   */
  movePins(pins: Pin[]): Promise<void>
  /** Filtrele salvate ale contului, după `position`. Vezi `src/lib/savedFilters.ts`. */
  listSavedFilters(): Promise<SavedFilter[]>
  createSavedFilter(input: NewSavedFilter): Promise<SavedFilter>
  updateSavedFilter(id: string, patch: Partial<NewSavedFilter>): Promise<SavedFilter>
  /** Și fixarea lui, dacă era fixat (trigger în bază, oglindit local). */
  deleteSavedFilter(id: string): Promise<void>
  /** Doar pe învelișul offline — vezi `src/data/offline/types.ts`. */
  cache?: import('./offline/types').CacheReader
  sync?: import('./offline/types').SyncControl
}

/** Slugify a theme name into a key, unique within `existing`. */
export function themeKey(name: string, existing: string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFD')
      .replace(/[̀-ͯ]/g, '')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '')
      .slice(0, 24) || 'tema'
  if (!existing.includes(base)) return base
  let n = 2
  while (existing.includes(`${base}-${n}`)) n++
  return `${base}-${n}`
}
