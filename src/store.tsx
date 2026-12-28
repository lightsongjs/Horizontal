// App store: loads projects, and the selected project's waves + themes +
// issues through the repository. Exposes mutations with optimistic updates and
// memoized derived data (layers, states, completion).

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
} from 'react'
import { repository } from './data'
import { invalidateThreadSummary, noteThreadSeen } from './data/threadSummary'
import { useAuth } from './auth'
import { duplicateSprint, placeSprint, sprintName } from './lib/sprints'
import { applyOrder, loadOrder, saveOrder } from './lib/projectOrder'
import type { NewIssue, NewObstacle, NewProject, NewSavedFilter } from './data/repository'
import { filterIssues, type MatchContext, type SavedFilter } from './lib/savedFilters'
import {
  DependencyCycleError,
  computeLayers,
  deriveState,
  indexById,
  projectCompletion,
  unblocks,
} from './lib/engine'
import { buildSmartLists, smartListRange, type SmartLists } from './lib/schedule'
import { onlyMine } from './lib/ownership'
import { isDormant, nextReveal, routineProjectIds } from './lib/routines'
import { didJumpOnComplete, jumpNotice } from './lib/recurrence'
import { applyIssuePatch, planPatch } from './lib/issuePatch'
import { blockedBy, detectObstacleCycle } from './lib/obstacles'
import { landingWave, visibleWaves } from './lib/waveBar'
import { groupInbox, reconcileInbox, withCreation } from './lib/thread'
import { withPin, withoutPin, withPositions, type Pin, type PinKind } from './lib/pins'
import { shortLabels } from './lib/initials'
import type { Assignee, InboxRow, Issue, IssueState, Layers, Obstacle, ObstacleLink, Project, ProjectMember, Theme, Wave } from './lib/types'
import { errorMessage } from './lib/errorMessage'
import { LOCAL_DB_KEY } from './data/localRepository'
import { progressByProject } from './lib/progress'
import { debounce, otherLoadedProjects, shouldRefreshOnVisible, STALE_REFRESH_MS, syncRefreshStep } from './lib/refreshGate'
import type { ProjectBundle, SyncEvent, SyncStatus } from './data/offline/types'

interface HorizontalState {
  /**
   * Doar PORNIREA aplicației. `refresh()` nu îl mai ridică, iar asta e o
   * garanție, nu o optimizare: cât e true, `App` înlocuiește tot `<main>` cu
   * „Se încarcă…”, deci vizualizarea se demontează. O demontare la revenirea
   * în tab scotea `SplitView` din arbore, cleanup-ul lui `registerSplitHost`
   * ducea `dockedIssueId` la null, iar tichetul docat clipea ca modal peste
   * listă. Vezi `refreshing` pentru reîmprospătarea în fundal.
   */
  loading: boolean
  /** O reîmprospătare e în curs, dar datele vechi sunt pe ecran și rămân acolo. */
  refreshing: boolean
  /** Starea cozii offline, pentru indicatorul din header. Fără strat offline: mereu online, nimic în coadă. */
  syncStatus: SyncStatus
  error: string | null
  /** Pentru ce n-a trecut prin store (ex. deconectarea): același banner ca restul erorilor. */
  reportError(message: string): void
  refresh(): Promise<void>
  projects: Project[]
  project: Project | null
  waves: Wave[]
  themes: Theme[]
  issues: Issue[]
  /**
   * Id-ul proiectului pentru care listIssues() s-a încheiat. Issues se încarcă
   * lazy, per proiect, deci `issues.length === 0` nu poate distinge „încă nu
   * s-au încărcat” de „proiect fără tichete”; ăsta e semnalul explicit.
   */
  issuesLoadedFor: string | null
  /**
   * Id-ul proiectului pentru care încărcarea a eșuat. Complementul lui
   * `issuesLoadedFor`: fără el, un consumator care așteaptă datele (rezolvarea
   * unui deep link) ar aștepta la infinit după un eșec, iar o listă goală ar
   * părea „proiect fără tichete” în loc de „n-am putut încărca”.
   */
  issuesLoadFailedFor: string | null
  activeWave: number
  /**
   * Tichetele cu scadență din TOATE proiectele, tăiate în liste inteligente.
   * Derivat, nu stocat separat — vezi `dueIssues` în implementare.
   */
  smartLists: SmartLists
  /** Sarcinile cu scadență din fereastra listelor inteligente (cache inclus) — „Gata" din notificare și mementourile de pe desktop le caută aici. */
  dueIssues: Issue[]
  /** Fereastra de scadențe a fost adusă cel puțin o dată. */
  dueLoaded: boolean
  /**
   * Tichetele NEBIFATE din toate proiectele, cu sau fără scadență — ca
   * `dueIssues`, derivat: varianta din `allIssues` câștigă. Hrănește numerele
   * din sertar și filtrele salvate.
   */
  openIssues: Issue[]
  /** `openIssues` a fost adus cel puțin o dată (din rețea sau din bază). */
  openLoaded: boolean
  /** proiect → câte tichete deschise are. Rutinele adormite nu se numără. */
  openCountByProject: Record<string, number>
  /** Cât la sută din proiect e gata (0–100), pentru cerculețul lui. */
  progress: Record<string, number>
  /** Contul curent (`auth.users.id`), `null` în modul local. */
  myUserId: string | null
  /** Fixările din sertar, în ordinea fixării, sincronizate în cont. Vezi `lib/pins`. */
  pins: Pin[]
  pin(kind: PinKind, ref: string): Promise<void>
  unpin(kind: PinKind, ref: string): Promise<void>
  /** Ordinea trasă de mână: pozițiile din `movePin` (`lib/pins`), optimist. */
  movePins(moved: Pin[]): Promise<void>
  /** Filtrele salvate ale contului, după `position`. Vezi `lib/savedFilters`. */
  savedFilters: SavedFilter[]
  /** Lista de filtre a fost citită o dată (altfel „filtrul nu mai există" ar minți la pornire). */
  filtersLoaded: boolean
  /** Cine sunt și cine sunt ceilalți, acum — contextul regulilor (`matchesFilter`). */
  filterContext: MatchContext
  /** filtru → câte tichete deschise trec de el. */
  filterCounts: Record<string, number>
  /** Aruncă la eșec: editorul arată eroarea în foaie, nu în bannerul aplicației. */
  createSavedFilter(input: NewSavedFilter): Promise<SavedFilter>
  updateSavedFilter(id: string, patch: Partial<NewSavedFilter>): Promise<SavedFilter>
  deleteSavedFilter(id: string): Promise<void>
  assignees: Assignee[]
  /**
   * Conturile cu acces la proiectul activ (membri + admin) — pentru
   * selectoarele „către…"/„Assigned to". Vezi `src/lib/assigneeOptions.ts`.
   * Gol cât timp niciun proiect nu e deschis.
   */
  projectMembers: ProjectMember[]
  /**
   * Creează (dacă lipsește) rândul din `assignees` al unui membru fără cont
   * legat încă, apoi îl adaugă local — ca noul destinatar să fie selectabil
   * imediat, fără un refresh întreg. Vezi `ensure_project_assignee`.
   */
  ensureAssigneeForMember(projectId: string, userId: string): Promise<Assignee>
  /** Obstacolele proiectului activ, ordonate după `position`. */
  obstacles: Obstacle[]
  /** Muchiile obstacol → tichet ale proiectului activ. */
  obstacleLinks: ObstacleLink[]
  myAssigneeId: string | null
  /** id de assignee → eticheta de pe pastila cardului („MIR"). */
  assigneeShort: Record<string, string>
  /**
   * Cutia de pase, tăiată în „Necitite"/„Mai devreme" (`groupInbox`).
   * Transversal pe proiecte, ca `smartLists` — vezi `loadInbox`.
   */
  inbox: { fresh: InboxRow[]; rest: InboxRow[] }
  /** Fereastra de inbox a fost adusă cel puțin o dată. */
  inboxLoaded: boolean
  /**
   * Marchează firul unui tichet ca văzut — stinge bulina de necitit. Scrie și
   * pe server (`repository.markSeen`) și local, ca lista să nu aștepte un
   * refresh întreg ca să reflecte atingerea.
   *
   * `quiet`: un eșec nu se arată (firul l-a marcat singur, la încărcare — nu
   * e un gest al omului, deci nici eroarea nu e a lui).
   */
  markInboxSeen(issueId: string, opts?: { quiet?: boolean }): Promise<void>
  /**
   * Reîncarcă doar cutia de pase — tiparul lui `refreshing`, nu al lui
   * `loading`: o scriere în fir (`Thread.send`) schimbă `inboxRaw` pe server,
   * dar `upsertIssue` nu-l atinge, deci fără asta rândul pasat rămâne vizibil
   * și badge-ul din bara de jos continuă să-l numere până la un refresh întreg.
   * Nu ridică `loading` — ar demonta `<main>` (deci `SplitView`) sub tichetul
   * tocmai scris. Vezi `loadInbox`.
   */
  refreshInbox(): Promise<void>

  selectProject(id: string | null): void
  setActiveWave(wave: number): void
  createProject(input: NewProject): Promise<Project>
  updateProject(id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'accent' | 'type' | 'remindersOnly'>>): Promise<void>
  deleteProject(id: string): Promise<void>
  reorderProjects(ids: string[]): void
  createAssignee(name: string): Promise<Assignee>

  /** Sprint nou din data `AAAA-LL-ZZ` (nume = etichetă = „dd/mm/yy”, locul după dată). */
  createSprint(iso: string): Promise<void>
  renameWave(number: number, name: string, label: string): Promise<void>
  /** Noile poziții ale valurilor mutate prin tragere (`moveWave` din `lib/waveBar`). */
  reorderWaves(changes: { number: number; position: number }[]): Promise<void>
  deleteWave(number: number): Promise<void>
  /** Valurile arhivate ale proiectului deschis (H-17); `waves` nu le are. */
  archivedWaves: Wave[]
  /** Arhivează / scoate din arhivă un val (tichetele lui rămân). */
  archiveWave(number: number, archived: boolean): Promise<void>

  createTheme(name: string, color: string): Promise<Theme | null>
  updateTheme(key: string, patch: Partial<Pick<Theme, 'name' | 'color'>>): Promise<void>
  deleteTheme(key: string): Promise<void>

  toggleDone(id: string): Promise<void>
  /**
   * Nenul cât ține toast-ul care a urmat unei bife pe o sarcină recurentă.
   * `dueAt`/`remindAt` de aici sunt valorile de ÎNAINTE de salt, ținute doar
   * în memorie — nu există coloane `prev_due_at` în bază (vezi `undoRecurrence`).
   */
  recurrenceUndo: { id: string; label: string; dueAt: string | null; remindAt: string | null; snoozedFrom: string | null } | null
  /** Scrie înapoi valorile de dinainte de salt și golește `recurrenceUndo`. */
  undoRecurrence(): Promise<void>
  clearRecurrenceUndo(): void
  createIssue(input: NewIssue): Promise<Issue>
  updateIssue(id: string, patch: Partial<Issue>): Promise<void>
  /**
   * Mai multe scrieri deodată (glisarea unui rând, bara de selecție), fiecare
   * prin coada per-tichet (`enqueueWrite`) și cu ecou optimist — rândul se
   * mută pe ecran înainte să răspundă baza, ca la `toggleDone`. Întoarce ce a
   * răspuns baza (pentru „au sărit" la recurente) și câte au picat.
   */
  applyWrites(writes: { id: string; patch: Partial<Issue> }[]): Promise<{ saved: Issue[]; failed: number }>
  /**
   * Ștergerea amânată: rândurile dispar din listele inteligente acum, iar
   * ștergerea pleacă abia când expiră toastul (vezi `offerUndo`).
   */
  hideIssues(ids: string[]): void
  unhideIssues(ids: string[]): void
  /** Ce stă ascuns cât ține fereastra de anulare — și „Listă" / „Cards" îl sar (`useOrderedLayers`). */
  hiddenIds: ReadonlySet<string>
  /**
   * Toastul cu „Anulează" al unei acțiuni din listă. Unul singur: o acțiune
   * nouă îl închide pe cel vechi ca expirat (o ștergere amânată pleacă atunci).
   */
  undoEntry: UndoEntry | null
  offerUndo(entry: Omit<UndoEntry, 'seq'>): void
  /** „Anulează" apăsat. */
  takeUndo(): void
  /** Toastul a expirat (sau pagina se ascunde): ce era amânat se execută. */
  expireUndo(): void
  deleteIssue(id: string): Promise<void>
  /**
   * Mută tichetul în alt proiect, cu număr nou (`HZ-12` → `APO-07`), și
   * întoarce tichetul de acum. Scoate ID-ul vechi din toate listele derivate
   * (proiect, liste inteligente, deschise, „Ale mele"), pune tichetul nou în
   * ele, apoi cere un `refresh()`. Foaia deschisă și URL-ul NU sunt treaba
   * store-ului — vezi `useMoveIssue` din `hooks.ts`.
   */
  moveIssue(id: string, targetProjectId: string): Promise<Issue>
  deleteIssues(ids: string[]): Promise<void>
  /**
   * Scrie un tichet deja mutat de altundeva (nu de `repository.updateIssue`)
   * direct în stare — folosit de `Thread.tsx` după `postToThread`, al cărui
   * răspuns NU poartă `deps` (vezi comentariul din `supabaseRepository.ts`).
   * Apelantul răspunde să păstreze `deps` din tichetul vechi.
   */
  upsertIssue(issue: Issue): void

  createObstacle(input: Omit<NewObstacle, 'projectId'>): Promise<Obstacle | null>
  updateObstacle(id: string, patch: Partial<Obstacle>): Promise<void>
  deleteObstacle(id: string): Promise<void>
  setObstacleIssues(obstacleId: string, issueIds: string[]): Promise<void>
  setIssueObstacles(issueId: string, obstacleIds: string[]): Promise<void>

  // derived helpers
  byId: Record<string, Issue>
  layers: Layers
  stateOf(id: string): IssueState
  unblockedBy(id: string): Issue[]
  completion(projectId: string): number
  themeOf(key: string): Theme | undefined
  /**
   * issueId → obstacolele deschise ȘI blocante care îl ating. Singura sursă:
   * nicio componentă nu recalculează asta. Vezi src/lib/obstacles.ts.
   */
  blockedByObstacle: Record<string, string[]>
  obstaclesOf(issueId: string): Obstacle[]
  issuesOf(obstacleId: string): Issue[]
}

/**
 * Serializează scrierile pe update-issue ale ACELUIAȘI tichet.
 *
 * `toggleDone` și `undoRecurrence` pot ținti același id la câteva secunde
 * distanță (bifă → ANULEAZĂ → bifă din nou, repede) — și, spre diferență de
 * `toggleDone`, `undoRecurrence` n-are niciun ecou optimist care să arate pe
 * ecran că scrierea e încă în zbor (vezi brief-ul Task 7: „nu există coloane
 * `prev_due_at`”). Fără coada asta, un răspuns întârziat ar putea ajunge DUPĂ
 * scrierea următoare și ar rescrie tăcut peste ea — bifă → anulare → bifă la
 * loc, dar anularea răspunde ultima și rândul rămâne nebifat în bază, cu
 * ecranul arătând altceva, până la următorul refresh. Nimic din interfață n-ar
 * trăda reordonarea asta.
 *
 * La modul, nu în componentă: nu ține stare React și nu citește props/state,
 * deci n-are ce să adauge la vreo listă de dependențe de `useCallback`.
 * Se înșiră pe SETTLE (`.then(run, run)`), nu pe succes — un `updateIssue`
 * respins nu are voie să înțepenească lanțul pentru restul sesiunii.
 */
function enqueueWrite<T>(queue: Map<string, Promise<unknown>>, id: string, run: () => Promise<T>): Promise<T> {
  const prev = queue.get(id) ?? Promise.resolve()
  const next = prev.then(run, run)
  queue.set(id, next.then(() => undefined, () => undefined))
  return next
}

export interface UndoEntry {
  /** Crește la fiecare intrare: cheia toastului, ca cronometrul să repornească. */
  seq: number
  label: string
  undo(): void
  /** Ce se face când fereastra de anulare se închide fără anulare. */
  expire?(): void
}

const Ctx = createContext<HorizontalState | null>(null)

export function HorizontalProvider({ children }: { children: ReactNode }) {
  const { session } = useAuth()
  const [loading, setLoading] = useState(true)
  const [refreshing, setRefreshing] = useState(false)
  const [error, setError] = useState<string | null>(null)
  // Un pas înapoi, ținut în memorie cât ține toast-ul: valorile dinainte de
  // salt. Nu în bază — greșeala pe care o repară („am atins bifa din greșeală")
  // se observă imediat sau deloc, iar două coloane nefolosite după trei secunde
  // ar fi fost greutate moartă în model.
  const [recurrenceUndo, setRecurrenceUndo] = useState<
    { id: string; label: string; dueAt: string | null; remindAt: string | null; snoozedFrom: string | null } | null
  >(null)
  // Coadă de scrieri per tichet — vezi `enqueueWrite`, la nivel de modul.
  const writeQueue = useRef<Map<string, Promise<unknown>>>(new Map())
  // Poza curentă a lui `recurrenceUndo`, pentru callback-uri (`deleteIssue`,
  // `deleteIssues`) care nu au deloc nevoie să se recreeze la fiecare
  // schimbare a toastului — la fel ca `allIssuesRef` mai sus.
  const recurrenceUndoRef = useRef(recurrenceUndo)
  useEffect(() => { recurrenceUndoRef.current = recurrenceUndo }, [recurrenceUndo])
  /**
   * Când s-a încheiat ultima încărcare completă. Ref, nu state: îl citește doar
   * ascultătorul de `visibilitychange`, iar ca state ar fi recreat `refresh` la
   * fiecare rulare și ar fi reatașat ascultătorul degeaba.
   */
  const lastRefreshAt = useRef<number | null>(null)
  const [projectOrder, setProjectOrder] = useState<string[]>(loadOrder)
  const [rawProjects, setRawProjects] = useState<Project[]>([])
  const [allWaves, setAllWaves] = useState<Wave[]>([])
  const [allThemes, setAllThemes] = useState<Theme[]>([])
  const [allIssues, setAllIssues] = useState<Issue[]>([])
  // Poza curentă a tichetelor pentru callback-urile async care au nevoie de
  // starea DINAINTE de scriere (vezi `updateIssue`): o închidere peste
  // `allIssues` ar vedea valoarea din randarea în care s-a creat callback-ul.
  const allIssuesRef = useRef<Issue[]>([])
  useEffect(() => { allIssuesRef.current = allIssues }, [allIssues])
  const [allObstacles, setAllObstacles] = useState<Obstacle[]>([])
  const [allObstacleLinks, setAllObstacleLinks] = useState<ObstacleLink[]>([])
  const [projectId, setProjectId] = useState<string | null>(null)
  // Proiectul cerut ULTIMA dată, citit de răspunsurile async din
  // `selectProject` ca să nu așeze date sosite după o comutare.
  const currentProjectRef = useRef<string | null>(null)
  const [issuesLoadedFor, setIssuesLoadedFor] = useState<string | null>(null)
  const [issuesLoadFailedFor, setIssuesLoadFailedFor] = useState<string | null>(null)
  const [activeWave, setActiveWave] = useState(1)
  // Rezultatul brut al lui listDueIssues. NU e sursa de adevăr: `dueIssues` mai
  // jos preferă versiunea din `allIssues` pentru tichetele unui proiect
  // încărcat, ca o bifă dată într-o listă inteligentă să nu trebuiască scrisă
  // în două locuri (și deci să nu se poată desincroniza).
  const [dueRaw, setDueRaw] = useState<Issue[]>([])
  // Șterse în așteptare (toastul de anulare încă e pe ecran): invizibile în
  // listele inteligente, dar încă în bază. Vezi `hideIssues`.
  const [hiddenIds, setHiddenIds] = useState<ReadonlySet<string>>(() => new Set())
  const [undoEntry, setUndoEntry] = useState<UndoEntry | null>(null)
  const undoRef = useRef<UndoEntry | null>(null)
  const undoSeq = useRef(0)
  const [dueLoaded, setDueLoaded] = useState(false)
  // Tichetele nebifate din toate proiectele. Ca `dueRaw`: NU e sursa de
  // adevăr, `openIssues` preferă varianta din `allIssues`.
  const [openRaw, setOpenRaw] = useState<Issue[]>([])
  const [openLoaded, setOpenLoaded] = useState(false)
  const [pins, setPins] = useState<Pin[]>([])
  const [savedFilters, setSavedFilters] = useState<SavedFilter[]>([])
  const [filtersLoaded, setFiltersLoaded] = useState(false)
  // Cutia de pase. Transversal pe proiecte, ca `dueRaw` — vezi `loadInbox`.
  const [inboxRaw, setInboxRaw] = useState<InboxRow[]>([])
  const [inboxLoaded, setInboxLoaded] = useState(false)
  /**
   * Proiectele pentru care listIssues() a adus TOATE tichetele. Doar pentru
   * ele se poate calcula un procent de completare: listele inteligente aduc
   * tichete izolate din proiecte neîncărcate, iar un „1 din 1 bifat" dintr-un
   * proiect de 40 de tichete ar arăta 100%.
   */
  const [loadedProjects, setLoadedProjects] = useState<Set<string>>(() => new Set())
  const [assignees, setAssignees] = useState<Assignee[]>([])
  // Rostrul de membri, cache-uit per proiect ca `allWaves`/`allObstacles` —
  // vezi motivul din `refresh`: obstacolele vin în ACELAȘI Promise.all ca
  // tichetele, ca poarta valului să nu clipească. `ProjectMember` n-are
  // `projectId` (nu-i trebuie apelantului RPC-ului), deci-l purtăm alături
  // doar în cache-ul local.
  const [allProjectMembers, setAllProjectMembers] = useState<(ProjectMember & { projectId: string })[]>([])
  // Cine sunt, ca assignee. Vine din sesiune, nu dintr-un „eu sunt X" salvat
  // local: creatorul unui tichet și autorul unui comentariu sunt fapte, iar un
  // `localStorage` se poate minți. `null` = contul nu e legat de niciun nume.
  const myAssigneeId = useMemo(
    () => assignees.find((a) => a.userId === session?.user.id)?.id ?? null,
    [assignees, session],
  )

  /**
   * Așază datele unui proiect în store. O singură funcție pentru cele trei
   * drumuri — cache la pornire, `selectProject`, `refresh` — fiindcă regula
   * legăturilor de obstacol (scoase pe baza obstacolelor VECHI, citite din
   * `prev` în actualizatorul funcțional) e ușor de greșit, și ar fi fost
   * scrisă de trei ori.
   *
   * `authoritative: false` = cadrul din cache: datele se ARATĂ, dar proiectul
   * nu se declară încărcat. `issuesLoadedFor` e semnalul pe care rezolvitorul
   * de deep link (App.tsx) îl citește ca „lista e completă": un `/HZ-12` mai
   * nou decât cache-ul ar fi primit „nu mai există" și URL-ul rescris, înainte
   * ca rețeaua să apuce să-l aducă. La fel `loadedProjects` — un procent de
   * completare din cache ar fi unul vechi. Drumul de rețea rămâne autoritar,
   * chiar când el însuși cade pe cache (offline): acela e tot ce vom ști.
   */
  const applyProjectBundle = useCallback((id: string, b: ProjectBundle, { authoritative }: { authoritative: boolean }) => {
    setAllWaves((prev) => [...prev.filter((x) => x.projectId !== id), ...b.waves])
    setAllThemes((prev) => [...prev.filter((x) => x.projectId !== id), ...b.themes])
    setAllIssues((prev) => [...prev.filter((i) => i.projectId !== id), ...b.issues])
    setAllProjectMembers((prev) => [
      ...prev.filter((x) => x.projectId !== id),
      ...b.members.map((m) => ({ ...m, projectId: id })),
    ])
    // `ObstacleLink` n-are `projectId` direct, deci legăturile stale ale
    // acestui proiect (inclusiv ale unui obstacol între timp șters) se scot
    // pe baza obstacolelor lui VECHI, nu doar completate peste — altfel un
    // refresh repetat ar duplica aceleași legături la infinit.
    //
    // Setul de id-uri „vechi” se citește din `prev`, în interiorul
    // actualizatorului funcțional al lui `setAllObstacles`, NU dintr-un
    // `allObstacles` închis peste clojura apelantului: acela ar fi o poză
    // dinaintea acestui load, iar filtrarea pe o poză veche ar lăsa
    // legătura orfană a unui obstacol șters chiar în timpul lui Promise.all.
    // Actualizatorul rămâne pur — fără await, fără citiri din alt state —
    // fiindcă rulează în faza de randare a lui React.
    setAllObstacles((prev) => {
      const staleObstacleIds = new Set(prev.filter((x) => x.projectId === id).map((x) => x.id))
      setAllObstacleLinks((links) => [
        ...links.filter((l) => !staleObstacleIds.has(l.obstacleId)),
        ...b.obstacleLinks,
      ])
      return [...prev.filter((x) => x.projectId !== id), ...b.obstacles]
    })
    if (!authoritative) return
    setIssuesLoadedFor(id)
    setLoadedProjects((prev) => new Set(prev).add(id))
  }, [])

  /**
   * Eticheta scurtă a fiecărui assignee, pentru pastila de pe card: cea mai
   * scurtă care îl distinge de ceilalți (vezi `shortLabels`). Se calculează o
   * dată aici, nu în fiecare card: regula se uită la TOATĂ lista, deci un
   * card singur n-ar putea-o afla, iar N carduri ar reface același calcul.
   */
  const assigneeShort = useMemo(() => {
    const labels = shortLabels(assignees.map((a) => a.name))
    return Object.fromEntries(assignees.map((a, i) => [a.id, labels[i]])) as Record<string, string>
  }, [assignees])

  /**
   * Aduce fereastra de scadențe. Eșecul e tăcut în afară de `error`: listele
   * inteligente sunt o secțiune a aplicației, nu o condiție de pornire, deci un
   * Supabase indisponibil nu are voie să blocheze deschiderea unui proiect.
   */
  const loadDue = useCallback(async () => {
    try {
      const rows = await repository.listDueIssues(smartListRange(new Date()))
      setDueRaw(rows)
      setDueLoaded(true)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [])

  /**
   * Aduce cutia de pase. Transversal pe proiecte, ca `loadDue` — NU intră în
   * Promise.all-ul per-proiect din `refresh`/`selectProject`: acolo ar fi
   * refăcută la fiecare comutare de proiect și ar lipsi exact când nu e niciun
   * proiect deschis, adică fix pe ecranul „Ale mele". Eșecul e tăcut în afară
   * de `error`, ca `loadDue`: un Supabase indisponibil nu blochează pornirea.
   */
  /** Tichetele deschise, transversal. Ca `loadDue`: un eșec nu blochează pornirea. */
  const loadOpen = useCallback(async () => {
    try {
      setOpenRaw(await repository.listOpenIssues())
      setOpenLoaded(true)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [])

  // Doar un desen: la eșec (offline) cerculețele rămân cum erau, fără banner.
  const [doneRaw, setDoneRaw] = useState<Record<string, number>>({})
  const loadDone = useCallback(async () => {
    try { setDoneRaw(await repository.countDoneByProject()) } catch { /* rămâne ce se știa */ }
  }, [])

  /**
   * Fixările. Tăcut la eșec, fără banner: un sertar fără pătrate e o
   * degradare, nu o eroare — și pe o bază fără migrarea de fixări (mediu
   * vechi) aplicația trebuie să pornească la fel.
   */
  const loadPins = useCallback(async () => {
    try {
      setPins(await repository.listPins())
    } catch (e) {
      console.warn('fixările nu s-au putut încărca', e)
    }
  }, [])

  /** Filtrele salvate. Tăcut la eșec, ca fixările. */
  const loadFilters = useCallback(async () => {
    try {
      setSavedFilters(await repository.listSavedFilters())
    } catch (e) {
      console.warn('filtrele nu s-au putut încărca', e)
    } finally {
      setFiltersLoaded(true)
    }
  }, [])

  const loadInbox = useCallback(async () => {
    try {
      setInboxRaw(await repository.listInbox())
    } catch (e) {
      setError(errorMessage(e))
    } finally {
      setInboxLoaded(true)
    }
  }, [])

  const refresh = useCallback(async () => {
    setRefreshing(true)
    // O reîmprospătare completă rescrie tot ce vine din server — un pas de
    // anulare ținut local, peste valorile de dinainte de salt, n-are cum să
    // rămână corect după asta. Golit necondiționat, nu doar dacă id-ul se mai
    // potrivește: e o operație globală, nu una pe un singur tichet, ca la
    // ștergere.
    setRecurrenceUndo(null)
    setIssuesLoadFailedFor(null)
    // Rezumatele firului (foaia de telefon) se cer din nou la următoarea
    // deschidere: un comentariu venit de pe alt dispozitiv trebuie să se vadă.
    invalidateThreadSummary()
    void loadDue()
    void loadInbox()
    void loadOpen()
    void loadDone()
    void loadPins()
    void loadFilters()
    try {
      // Golirea cozii pornește, dar nu e așteptată: scrierile către server n-au
      // prag de timp, iar golirea așteaptă și lacătul dintre file — pe o legătură
      // agățată, `refreshing` s-ar fi învârtit la nesfârșit și butonul explicit
      // ar fi arătat stricat. Nici nu e nevoie: citirile de mai jos rejoacă
      // deja peste ele scrierile încă în coadă.
      void repository.sync?.flush()
      const p = await repository.listProjects()
      setRawProjects(p)
      // Celelalte proiecte din memorie (vezi `otherLoadedProjects`): numai
      // tichetele, pe care le citesc listele. Un eșec lasă poza veche, ca înainte.
      const others = Promise.all(otherLoadedProjects(allIssuesRef.current, projectId, p).map(async (id) => {
        const fresh = await repository.listIssues(id).catch(() => null)
        if (fresh && id !== currentProjectRef.current) {
          setAllIssues((prev) => [...prev.filter((i) => i.projectId !== id), ...fresh])
        }
      }))
      if (projectId) {
        // Obstacolele vin în ACELAȘI Promise.all cu tichetele: dacă ajungeau o
        // randare mai târziu, poarta valului apărea goală și apoi sărea la
        // patru, iar cardurile clipeau din „liber” în „blocat”.
        const [w, t, loaded, o, ol, pm] = await Promise.all([
          repository.listWaves(projectId),
          repository.listThemes(projectId),
          repository.listIssues(projectId),
          repository.listObstacles(projectId),
          repository.listObstacleLinks(projectId),
          // Doar pentru selectoarele „către…"/„Assigned to" — un eșec aici
          // (cache PostgREST nereîncărcat, grant schimbat, orice mediu fără
          // migrarea asta) nu are voie să pice TOT lotul: un `Promise.all` cu
          // ceilalți ar respinge tichetele/valurile/obstacolele, și boardul
          // întreg ar rămâne neîncărcat pentru o listă de selector. Selectorul
          // gol e o degradare acceptabilă; boardul gol nu e.
          repository.listProjectMembers(projectId).catch(() => []),
        ])
        // Ca în `selectProject`: omul a putut comuta cât a durat runda — un
        // proiect care nu mai e cel deschis nu se declară încărcat.
        if (projectId === currentProjectRef.current) {
          applyProjectBundle(projectId, { waves: w, themes: t, issues: loaded, obstacles: o, obstacleLinks: ol, members: pm }, { authoritative: true })
        }
      }
      await others
    } catch (e) {
      setError(errorMessage(e))
      // Același tratament ca în selectProject: marcăm eșecul, ca oricine
      // așteaptă datele proiectului să nu aștepte la infinit. `issuesLoadedFor`
      // rămâne cum era — datele vechi sunt încă în memorie și încă valide.
      if (projectId && projectId === currentProjectRef.current) setIssuesLoadFailedFor(projectId)
    } finally {
      // Și după un eșec: pragul măsoară „de când n-am mai încercat”, nu „de
      // când n-am mai reușit”. Altfel un Supabase căzut ar fi însemnat o
      // cerere la fiecare comutare de tab.
      lastRefreshAt.current = Date.now()
      setRefreshing(false)
    }
  }, [projectId, loadDue, loadInbox, loadOpen, loadDone, loadPins, loadFilters, applyProjectBundle])

  useEffect(() => {
    let alive = true
    ;(async () => {
      // Primul cadru din baza locală, fără să aștepte rețeaua. `loading` cade
      // aici — e doar al PORNIRII (CLAUDE.md, „Reîmprospătarea datelor"); ce
      // urmează e o reîmprospătare obișnuită, cu datele vechi pe ecran.
      const c = repository.cache
      if (c) {
        // O bază locală care nu răspunde e „n-am cache", nu un eșec de pornire:
        // o respingere aici ar fi sărit peste rețea și ar fi lăsat „Se încarcă…"
        // pe ecran pentru totdeauna.
        const [cp, ca, cd, ci, co, cpins, cf] = await Promise.all([c.projects(), c.assignees(), c.due(smartListRange(new Date())), c.inbox(), c.open(), c.pins(), c.filters()])
          .catch(() => [null, null, null, null, null, null, null] as const)
        if (alive && cp) {
          setRawProjects(cp)
          setAssignees(ca ?? [])
          if (cd) { setDueRaw(cd); setDueLoaded(true) }
          if (ci) { setInboxRaw(ci); setInboxLoaded(true) }
          if (co) { setOpenRaw(co); setOpenLoaded(true) }
          if (cpins) setPins(cpins)
          if (cf) { setSavedFilters(cf); setFiltersLoaded(true) }
          setLoading(false)
        }
      }
      try {
        const [p, a] = await Promise.all([repository.listProjects(), repository.listAssignees()])
        if (alive) { setRawProjects(p); setAssignees(a) }
        // Listele inteligente se cer în paralel cu proiectele: sunt prima
        // secțiune din sidebar și trebuie să aibă numere de la primul cadru.
        // La fel cutia de pase — ecranul „Ale mele" trebuie să aibă badge-ul
        // corect de la primul cadru, fără să aștepte deschiderea unui proiect.
        if (alive) { void loadDue(); void loadInbox(); void loadOpen(); void loadDone(); void loadPins(); void loadFilters() }
        // Restul proiectelor în fundal, ca offline să existe și ce n-ai deschis azi.
        void repository.sync?.prefetchAll()
      } catch (e) {
        if (alive) setError(errorMessage(e))
      } finally {
        if (alive) {
          lastRefreshAt.current = Date.now()
          setLoading(false)
        }
      }
    })()
    return () => { alive = false }
  }, [loadDue, loadInbox, loadOpen, loadDone, loadPins, loadFilters])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState !== 'visible') return
      if (!shouldRefreshOnVisible(lastRefreshAt.current, Date.now())) return
      void refresh()
    }
    document.addEventListener('visibilitychange', onVisible)
    return () => document.removeEventListener('visibilitychange', onVisible)
  }, [refresh])

  // Reconectarea și golirea cozii: reîncărcare completă, fără prag (vezi
  // `syncRefreshStep`). Una singură odată; ce cere o alta cât rulează se
  // strânge într-o reluare, fiindcă o citire din runda în curs poate să fi
  // căzut pe baza locală înainte să revină rețeaua.
  const refreshRef = useRef(refresh)
  refreshRef.current = refresh
  const syncRefresh = useRef({ running: false, again: false })
  const refreshAfterSync = useCallback(() => {
    const r = syncRefresh.current
    if (r.running) { r.again = true; return }
    r.running = true
    void (async () => {
      do { r.again = false; await refreshRef.current() } while (r.again)
      r.running = false
    })()
  }, [])
  useEffect(() => {
    window.addEventListener('online', refreshAfterSync)
    return () => window.removeEventListener('online', refreshAfterSync)
  }, [refreshAfterSync])

  const projects = useMemo(() => applyOrder(rawProjects, projectOrder), [rawProjects, projectOrder])
  const project = useMemo(() => projects.find((p) => p.id === projectId) ?? null, [projects, projectId])
  const issues = useMemo(() => allIssues.filter((i) => i.projectId === projectId), [allIssues, projectId])
  // Arhivatele (H-17) nu sunt în `waves` — taburile, alegerile, „Cards" nu le
  // văd —, afară de cel deschis acum din foaia „Valuri" (`visibleWaves`).
  const projectWaves = useMemo(
    () => allWaves.filter((w) => w.projectId === projectId).sort((a, b) => a.position - b.position),
    [allWaves, projectId],
  )
  const waves = useMemo(() => visibleWaves(projectWaves, activeWave), [projectWaves, activeWave])
  const archivedWaves = useMemo(() => projectWaves.filter((w) => !!w.archivedAt), [projectWaves])
  const themes = useMemo(() => allThemes.filter((t) => t.projectId === projectId), [allThemes, projectId])
  const obstacles = useMemo(
    () => allObstacles.filter((o) => o.projectId === projectId),
    [allObstacles, projectId],
  )
  const obstacleLinks = useMemo(() => {
    const mine = new Set(obstacles.map((o) => o.id))
    return allObstacleLinks.filter((l) => mine.has(l.obstacleId))
  }, [allObstacleLinks, obstacles])
  const projectMembers = useMemo(
    () => allProjectMembers.filter((m) => m.projectId === projectId).map(({ userId, email }) => ({ userId, email })),
    [allProjectMembers, projectId],
  )

  /**
   * Tichetele cu scadență, cu O SINGURĂ sursă de adevăr pentru fiecare.
   *
   * `allIssues` e mai proaspăt pentru proiectele deschise (acolo ajung toate
   * mutațiile prin `upsertIssue`), deci versiunea de acolo câștigă. Iar un
   * tichet care a primit scadență chiar acum, într-un proiect deschis, apare
   * imediat în liste fără să reinterogăm serverul. Rezultatul e derivat, deci
   * nu există al doilea loc de scris și nimic nu se poate desincroniza.
   */
  const dueIssues = useMemo(() => {
    const fresh = new Map(allIssues.map((i) => [i.id, i]))
    const known = new Set(dueRaw.map((i) => i.id))
    const merged = dueRaw.map((i) => fresh.get(i.id) ?? i)
    for (const i of allIssues) if (i.dueAt && !known.has(i.id)) merged.push(i)
    return merged.filter((i) => i.dueAt && !hiddenIds.has(i.id))
  }, [dueRaw, allIssues, hiddenIds])

  // O rutină iese din ascunzătoare la ora ei fără date noi, deci listele se
  // recalculează atunci: `revealTick` e ceasul, armat pe cea mai apropiată.
  const routines = useMemo(() => routineProjectIds(rawProjects), [rawProjects])
  const [revealTick, setRevealTick] = useState(0)
  // „Azi" și „7 zile" arată doar ce e AL MEU (`isMine`: pasat mie, sau nepasat
  // și creat de mine / fără autor). Proiectele și filtrele salvate văd tot —
  // ele au regulile lor. Fără identitate completă `onlyMine` nu taie nimic.
  const sessionUserId = session?.user.id ?? null
  /** Ca `dueIssues`: o singură sursă pe tichet, `allIssues` câștigă. */
  const openIssues = useMemo(() => {
    const m = new Map<string, Issue>()
    for (const i of openRaw) m.set(i.id, i)
    for (const i of allIssues) m.set(i.id, i)
    return [...m.values()].filter((i) => !i.done && !hiddenIds.has(i.id))
  }, [openRaw, allIssues, hiddenIds])
  // Fixatele NU se adaugă aici: fixarea doar ordonează o listă din care
  // tichetul face oricum parte (`buildSmartLists`, „Sarcini fixate").
  const myDueIssues = useMemo(
    () => onlyMine(dueIssues, { assigneeId: myAssigneeId, userId: sessionUserId }),
    [dueIssues, myAssigneeId, sessionUserId],
  )
  const smartLists = useMemo(
    () => buildSmartLists(myDueIssues, new Date(), routines),
    [myDueIssues, routines, revealTick],
  )
  useEffect(() => {
    const at = nextReveal(myDueIssues, routines, new Date())
    if (at === null) return
    // Plafonat: `setTimeout` peste ~24,8 zile se declanșează imediat.
    const t = setTimeout(() => setRevealTick((n) => n + 1), Math.min(at - Date.now() + 500, 86_400_000))
    return () => clearTimeout(t)
  }, [myDueIssues, routines, revealTick])
  const dueIssuesRef = useRef<Issue[]>([])
  dueIssuesRef.current = dueIssues

  const openIssuesRef = useRef<Issue[]>([])
  openIssuesRef.current = openIssues
  const openCountByProject = useMemo(() => {
    const now = new Date()
    const out: Record<string, number> = {}
    for (const i of openIssues) {
      if (isDormant(i, routines, now)) continue
      out[i.projectId] = (out[i.projectId] ?? 0) + 1
    }
    return out
  }, [openIssues, routines, revealTick])
  // Proiectele din memorie se numără din tichetele lor, ca o bifă să miște
  // cerculețul pe loc; celelalte, din numărătoarea serverului.
  const progress = useMemo(() => {
    const done = { ...doneRaw }
    for (const id of new Set(allIssues.map((i) => i.projectId))) done[id] = 0
    for (const i of allIssues) if (i.done) done[i.projectId] += 1
    return progressByProject(openCountByProject, done)
  }, [doneRaw, allIssues, openCountByProject])

  const pin = useCallback(async (kind: PinKind, ref: string) => {
    setPins((prev) => withPin(prev, kind, ref))
    try {
      const saved = await repository.addPin(kind, ref)
      setPins((prev) => [...withoutPin(prev, kind, ref), saved])
    } catch (e) {
      setPins((prev) => withoutPin(prev, kind, ref))
      setError(errorMessage(e))
    }
  }, [])
  const myUserId = session?.user.id ?? null
  const filterContext = useMemo<MatchContext>(
    () => ({ now: new Date(), assignees, me: { assigneeId: myAssigneeId, userId: myUserId }, routines }),
    // `revealTick`: „acum" se mută odată cu rutinele care ies din ascunzătoare.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [assignees, myAssigneeId, myUserId, routines, revealTick, openIssues],
  )
  const filterCounts = useMemo(
    () => Object.fromEntries(savedFilters.map((f) => [f.id, filterIssues(openIssues, f.rules, filterContext).length])),
    [savedFilters, openIssues, filterContext],
  )

  const createSavedFilter = useCallback(async (input: NewSavedFilter) => {
    const f = await repository.createSavedFilter(input)
    setSavedFilters((prev) => [...prev, f])
    return f
  }, [])
  const updateSavedFilter = useCallback(async (id: string, patch: Partial<NewSavedFilter>) => {
    const f = await repository.updateSavedFilter(id, patch)
    setSavedFilters((prev) => prev.map((x) => (x.id === id ? f : x)))
    return f
  }, [])
  const deleteSavedFilter = useCallback(async (id: string) => {
    await repository.deleteSavedFilter(id)
    setSavedFilters((prev) => prev.filter((x) => x.id !== id))
    // Triggerul din bază a scos și fixarea; aici doar oglindim.
    setPins((prev) => withoutPin(prev, 'filter', id))
  }, [])

  const unpin = useCallback(async (kind: PinKind, ref: string) => {
    let old: Pin | undefined
    setPins((prev) => { old = prev.find((p) => p.kind === kind && p.ref === ref); return withoutPin(prev, kind, ref) })
    try {
      await repository.removePin(kind, ref)
    } catch (e) {
      if (old) { const back = old; setPins((prev) => [...withoutPin(prev, kind, ref), back]) }
      setError(errorMessage(e))
    }
  }, [])

  const movePins = useCallback(async (moved: Pin[]) => {
    if (moved.length === 0) return
    let before: Pin[] = []
    setPins((prev) => { before = prev; return withPositions(prev, moved) })
    try {
      await repository.movePins(moved)
    } catch (e) {
      // Înapoi doar pozițiile atinse aici: o fixare adăugată între timp rămâne.
      const back = before.filter((p) => moved.some((m) => m.kind === p.kind && m.ref === p.ref))
      setPins((prev) => withPositions(prev, back))
      setError(errorMessage(e))
    }
  }, [])

  /**
   * Cutia de pase, cu aceeași regulă ca `dueIssues`: instantaneul din
   * `inbox_rows` e reconciliat cu tichetele încărcate înainte de grupare.
   * Fără asta, orice scriere care NU trece prin `post_to_thread` (adică
   * salvarea din formular) lăsa lista în urmă până la următorul refresh:
   * îți puneai numele și „Ale mele" rămânea gol, ți-l scoteai și rândul
   * rămânea acolo. Vezi `reconcileInbox`.
   */
  const inbox = useMemo(
    () => groupInbox(reconcileInbox(inboxRaw, allIssues, myAssigneeId).map((r) => withCreation(r, myUserId))),
    [inboxRaw, allIssues, myAssigneeId, myUserId],
  )

  /**
   * Vezi contractul din interfață: scrie și pe server, și local — local ca
   * bulina să se stingă fără să aștepte un `refresh()` întreg.
   */
  const markInboxSeen = useCallback(async (issueId: string, opts?: { quiet?: boolean }) => {
    try {
      await repository.markSeen(issueId)
      const at = new Date().toISOString()
      noteThreadSeen(issueId, at)
      setInboxRaw((prev) =>
        prev.map((r) => (r.issueId === issueId ? { ...r, seenAt: at } : r)),
      )
    } catch (e) {
      if (!opts?.quiet) setError(errorMessage(e))
    }
  }, [])

  const selectProject = useCallback(
    (id: string | null) => {
      // Reselectarea proiectului DEJA deschis nu e o navigare, deci nu resetează
      // nimic. Contează fiindcă închiderea unui ticket trece prin `history.back()`
      // → `popstate` → `onPop` (App.tsx), care aterizează pe `/project/<slug>`-ul
      // proiectului curent și chema selectProject cu același id: valul activ
      // sărea de pe II pe `currentWave` (mereu 1), plus o reîncărcare inutilă.
      //
      // Comparat cu ref-ul, nu cu `projectId` din clojură: sidebarul cheamă
      // `selectProject(null)` (ieșirea din lista inteligentă) și apoi
      // `selectProject(id)` în ACELAȘI tick. Clojura vedea încă proiectul
      // încărcat sub listă, deci al doilea apel trecea drept reselectare și
      // primul click pe proiectul unei sarcini deschise ducea pe „Toate
      // proiectele". Ref-ul e scris sincron mai jos, deci vede primul apel.
      if (id === currentProjectRef.current) return
      // O navigare reală, nu o reselectare fără efect (vezi mai sus) — un pas
      // de anulare ținut pentru tichetul de pe ecranul VECHI n-are ce căuta
      // pe cel nou. Necondiționat, ca la `refresh`: e legat de navigare, nu de
      // un singur tichet.
      setRecurrenceUndo(null)
      setProjectId(id)
      currentProjectRef.current = id
      // La schimbarea proiectului, „încărcat” redevine fals până sosesc datele,
      // ca un consumator să nu citească snapshot-ul altui proiect.
      setIssuesLoadedFor((cur) => (cur === id ? cur : null))
      setIssuesLoadFailedFor(null)
      if (!id) return
      const proj = projects.find((p) => p.id === id)
      setActiveWave(proj?.currentWave ?? 1)
      void (async () => {
        // Primul cadru din cache — un proiect deschis ieri se vede imediat,
        // și offline. Rețeaua vine după și îl înlocuiește.
        // Un cache care nu răspunde nu oprește rețeaua — vezi pornirea.
        const cached = await repository.cache?.project(id).catch(() => null)
        // Un răspuns sosit după ce omul a trecut pe alt proiect nu mai are ce
        // căuta pe ecran — și ar fi declarat încărcat un proiect care nu mai e
        // cel deschis.
        if (id !== currentProjectRef.current) return
        if (cached) applyProjectBundle(id, cached, { authoritative: false })
        try {
          // Obstacolele în ACELAȘI Promise.all cu tichetele — vezi motivul din
          // `refresh`: un `await` separat ar face poarta valului să apară goală și
          // apoi să sară la patru, cu cardurile clipind din „liber" în „blocat".
          const [w, t, loaded, o, ol, pm] = await Promise.all([
            repository.listWaves(id),
            repository.listThemes(id),
            repository.listIssues(id),
            repository.listObstacles(id),
            repository.listObstacleLinks(id),
            // Vezi motivul din `refresh`: izolat cu `.catch`, ca un eșec pe
            // selector să nu picteze tot proiectul ca „n-a putut fi încărcat".
            repository.listProjectMembers(id).catch(() => []),
          ])
          if (id !== currentProjectRef.current) return
          applyProjectBundle(id, { waves: w, themes: t, issues: loaded, obstacles: o, obstacleLinks: ol, members: pm }, { authoritative: true })
          // Valul memorat nu mai există (șters) sau e arhivat: primul val REAL,
          // nu Notițele — altfel proiectul se deschidea pe Notițe, iar un tichet
          // nou primea un val inexistent („Val 1" în APIs, care are II…IX).
          const land = landingWave(w, proj?.currentWave ?? 1)
          if (land !== null && land !== (proj?.currentWave ?? 1)) setActiveWave(land)
        } catch (e) {
          if (id !== currentProjectRef.current) return
          setError(errorMessage(e))
          // `issuesLoadedFor` rămâne null (n-avem date autoritare), dar
          // semnalăm explicit eșecul: altfel cine așteaptă încărcarea (deep
          // link în curs de rezolvare) rămâne blocat pe vecie. Și cu un cadru
          // din cache pe ecran — acela nu declară proiectul încărcat, deci fără
          // semnalul ăsta deep link-ul ar aștepta la nesfârșit.
          setIssuesLoadFailedFor(id)
        }
      })()
    },
    [projects, projectId, applyProjectBundle],
  )

  const upsertIssue = useCallback((issue: Issue) => {
    setAllIssues((prev) => {
      const i = prev.findIndex((x) => x.id === issue.id)
      if (i === -1) return [...prev, issue]
      const next = prev.slice()
      next[i] = issue
      return next
    })
  }, [])

  const [syncStatus, setSyncStatus] = useState<SyncStatus>(() => repository.sync?.status() ?? { offline: false, pending: 0, syncing: false })

  // Ce scrie coada, ce refuză serverul, ce scrie altă filă. Store-ul nu
  // inițiază nimic aici — doar își aliniază memoria cu ce s-a întâmplat.
  useEffect(() => {
    const s = repository.sync
    if (!s) return
    const forget = (ids: string[]) => {
      const gone = new Set(ids)
      const strip = (i: Issue) => (i.deps?.some((d) => gone.has(d)) ? { ...i, deps: i.deps.filter((d) => !gone.has(d)) } : i)
      setAllIssues((prev) => prev.filter((i) => !gone.has(i.id)).map(strip))
      setDueRaw((prev) => prev.filter((i) => !gone.has(i.id)))
      setOpenRaw((prev) => prev.filter((i) => !gone.has(i.id)))
      setInboxRaw((prev) => prev.filter((r) => !gone.has(r.issueId)))
    }
    let prev = s.status()
    let owed = false
    // Altă filă / alt panou a scris ceva: reîncărcare completă, o singură dată
    // după rafală, fără `loading` (deci fără clipire) — vezi `netWrite`.
    const stale = debounce(refreshAfterSync, STALE_REFRESH_MS)
    const off = s.subscribe((e: SyncEvent) => {
      if (e.type === 'stale') stale()
      else if (e.type === 'status') {
        setSyncStatus(e.status)
        const step = syncRefreshStep(owed, prev, e.status)
        owed = step.owed
        if (step.refresh) refreshAfterSync()
        prev = e.status
      }
      else if (e.type === 'issue') {
        upsertIssue(e.issue)
        setDueRaw((prev) => prev.map((i) => (i.id === e.issue.id ? e.issue : i)))
        setOpenRaw((prev) => prev.map((i) => (i.id === e.issue.id ? e.issue : i)))
      } else if (e.type === 'removed') forget(e.ids)
      else if (e.type === 'remap') {
        const r = (id: string) => (id === e.from ? e.to : id)
        const ren = (i: Issue) => (i.id === e.from || i.deps?.includes(e.from) ? { ...i, id: r(i.id), deps: i.deps.map(r) } : i)
        setAllIssues((prev) => prev.map(ren))
        setDueRaw((prev) => prev.map(ren))
        setOpenRaw((prev) => prev.map(ren))
      } else if (e.type === 'failed') {
        setError(e.message)
        if (e.revert) upsertIssue(e.revert)
        else if (e.issueId) forget([e.issueId])
      }
    })
    return () => { stale.cancel(); off() }
  }, [upsertIssue, refreshAfterSync])

  // Modul local (fără strat offline, deci fără canal): baza e chiar
  // `localStorage`, iar `storage` vine în CELELALTE documente ale originii —
  // altă filă sau celălalt panou al panoului dublu. Aceeași reîncărcare cu
  // debounce ca la `stale`.
  useEffect(() => {
    if (repository.sync) return
    const stale = debounce(refreshAfterSync, STALE_REFRESH_MS)
    const onStorage = (e: StorageEvent) => { if (e.key === LOCAL_DB_KEY) stale() }
    window.addEventListener('storage', onStorage)
    return () => { stale.cancel(); window.removeEventListener('storage', onStorage) }
  }, [refreshAfterSync])

  const reorderProjects = useCallback((ids: string[]) => {
    setProjectOrder(ids)
    saveOrder(ids)
  }, [])

  const createProject = useCallback(async (input: NewProject) => {
    const created = await repository.createProject(input)
    setRawProjects((prev) => [...prev, created])
    const w = await repository.listWaves(created.id)
    setAllWaves((prev) => [...prev, ...w])
    return created
  }, [])

  const updateProject = useCallback(async (id: string, patch: Partial<Pick<Project, 'name' | 'description' | 'accent' | 'type'>>) => {
    const updated = await repository.updateProject(id, patch)
    setRawProjects((prev) => prev.map((p) => (p.id === id ? updated : p)))
  }, [])

  const createAssignee = useCallback(async (name: string) => {
    const assignee = await repository.createAssignee(name)
    setAssignees((prev) => [...prev, assignee].sort((a, b) => a.name.localeCompare(b.name)))
    return assignee
  }, [])

  /**
   * Vezi contractul din interfață. `assignee.userId` poate să nu fie
   * `userId`-ul cerut dacă am pierdut o cursă cu o altă cerere concurentă
   * pentru ACELAȘI cont (`ensure_project_assignee` întoarce rândul celeilalte
   * cereri) — tot un rezultat corect, deci nu verificăm, doar îl adăugăm dacă
   * lipsește din cache-ul local.
   */
  const ensureAssigneeForMember = useCallback(async (pid: string, userId: string) => {
    const assignee = await repository.ensureAssigneeForMember(pid, userId)
    setAssignees((prev) =>
      prev.some((a) => a.id === assignee.id)
        ? prev
        : [...prev, assignee].sort((a, b) => a.name.localeCompare(b.name)),
    )
    return assignee
  }, [])

  const deleteProject = useCallback(async (id: string) => {
    await repository.deleteProject(id)
    setRawProjects((prev) => prev.filter((p) => p.id !== id))
    setAllWaves((prev) => prev.filter((w) => w.projectId !== id))
    setAllThemes((prev) => prev.filter((t) => t.projectId !== id))
    setAllIssues((prev) => prev.filter((i) => i.projectId !== id))
    // Cascadează și pe backend (vezi deleteProject din localRepository /
    // supabaseRepository): obstacolele proiectului dispar, deci și legăturile lor.
    setAllObstacles((prev) => {
      const gone = new Set(prev.filter((o) => o.projectId === id).map((o) => o.id))
      setAllObstacleLinks((links) => links.filter((l) => !gone.has(l.obstacleId)))
      return prev.filter((o) => o.projectId !== id)
    })
    setDueRaw((prev) => prev.filter((i) => i.projectId !== id))
    setOpenRaw((prev) => prev.filter((i) => i.projectId !== id))
    // Și „Ale mele”: rândul rămas aici ducea, la deschidere, la un „văzut” pe
    // un tichet care nu mai există.
    setInboxRaw((prev) => prev.filter((r) => r.projectId !== id))
    setAllProjectMembers((prev) => prev.filter((m) => m.projectId !== id))
    setLoadedProjects((prev) => { const n = new Set(prev); n.delete(id); return n })
    setProjectId((cur) => (cur === id ? null : cur))
    if (currentProjectRef.current === id) currentProjectRef.current = null
    setIssuesLoadedFor((cur) => (cur === id ? null : cur))
  }, [])

  // Un sprint se face dintr-o dată (`lib/sprints`): numele și eticheta sunt
  // „dd/mm/yy”, locul e înaintea primului sprint mai târziu. Cele de după se
  // dau întâi cu un loc (de la coadă), apoi intră sprintul — o eroare la
  // mijloc lasă cel mult o gaură în poziții, nu două valuri pe același loc.
  const createSprint = useCallback(
    async (iso: string) => {
      if (!projectId) return
      const name = sprintName(iso)
      if (!name) throw new Error('Alege o dată validă pentru sprint.')
      const own = allWaves.filter((w) => w.projectId === projectId)
      if (duplicateSprint(own, iso)) throw new Error(`Există deja sprintul ${name}.`)
      const { position, shifts } = placeSprint(own, iso)
      for (const s of shifts) await repository.updateWave(projectId, s.number, { position: s.position })
      const wave = await repository.createWave(projectId, name, name, position)
      const moved = new Map(shifts.map((s) => [s.number, s.position]))
      setAllWaves((prev) => [
        ...prev.map((w) => (w.projectId === projectId && moved.has(w.number) ? { ...w, position: moved.get(w.number)! } : w)),
        wave,
      ])
    },
    [projectId, allWaves],
  )

  const renameWave = useCallback(
    async (number: number, name: string, label: string) => {
      if (!projectId) return
      const updated = await repository.updateWave(projectId, number, { name, label })
      setAllWaves((prev) => prev.map((w) => (w.projectId === projectId && w.number === number ? updated : w)))
    },
    [projectId],
  )

  // Optimist: tragerea arată noua ordine pe loc, iar la eșec revine pe cea
  // veche — o ordine pe jumătate scrisă n-ar mai corespunde cu nimic din bază.
  const reorderWaves = useCallback(
    async (changes: { number: number; position: number }[]) => {
      if (!projectId || changes.length === 0) return
      const pos = new Map(changes.map((c) => [c.number, c.position]))
      let before: Wave[] = []
      setAllWaves((prev) => {
        before = prev
        return prev.map((w) => (w.projectId === projectId && pos.has(w.number) ? { ...w, position: pos.get(w.number)! } : w))
      })
      try {
        await Promise.all(changes.map((c) => repository.updateWave(projectId, c.number, { position: c.position })))
      } catch (e) {
        setAllWaves(before)
        throw e
      }
    },
    [projectId],
  )

  const deleteWave = useCallback(
    async (number: number) => {
      if (!projectId) return
      await repository.deleteWave(projectId, number)
      setAllWaves((prev) => prev.filter((w) => !(w.projectId === projectId && w.number === number)))
      setActiveWave((cur) => {
        if (cur !== number) return cur
        const remaining = allWaves.filter((w) => w.projectId === projectId && w.number !== number && !w.archivedAt)
        return remaining.length ? remaining.sort((a, b) => a.position - b.position)[0].number : 1
      })
    },
    [projectId, allWaves],
  )

  // Arhivarea din foaia „Valuri" (doar valuri fără tichete deschise — regula
  // e a foii, ca la API: `waveRemovalPlan`). Scoaterea din arhivă: `null`.
  const archiveWave = useCallback(
    async (number: number, archived: boolean) => {
      if (!projectId || number === 0) return
      const updated = await repository.updateWave(projectId, number, { archivedAt: archived ? new Date().toISOString() : null })
      setAllWaves((prev) => prev.map((w) => (w.projectId === projectId && w.number === number ? updated : w)))
      if (!archived) return
      setActiveWave((cur) => {
        if (cur !== number) return cur
        const land = landingWave(allWaves.filter((w) => w.projectId === projectId && w.number !== number), -1)
        return land ?? cur
      })
    },
    [projectId, allWaves],
  )

  const createTheme = useCallback(
    async (name: string, color: string) => {
      if (!projectId) return null
      const theme = await repository.createTheme(projectId, name, color)
      setAllThemes((prev) => [...prev, theme])
      return theme
    },
    [projectId],
  )

  const updateTheme = useCallback(
    async (key: string, patch: Partial<Pick<Theme, 'name' | 'color'>>) => {
      if (!projectId) return
      const updated = await repository.updateTheme(projectId, key, patch)
      setAllThemes((prev) => prev.map((t) => (t.projectId === projectId && t.key === key ? updated : t)))
    },
    [projectId],
  )

  const deleteTheme = useCallback(
    async (key: string) => {
      if (!projectId) return
      await repository.deleteTheme(projectId, key)
      setAllThemes((prev) => prev.filter((t) => !(t.projectId === projectId && t.key === key)))
      setAllIssues((prev) =>
        prev.map((i) => (i.projectId === projectId && i.theme === key ? { ...i, theme: '' } : i)),
      )
    },
    [projectId],
  )

  const toggleDone = useCallback(
    async (id: string) => {
      // Și în `dueIssues`: o sarcină dintr-o listă inteligentă poate aparține
      // unui proiect care nu a fost deschis niciodată, deci nu e în `allIssues`.
      const current = allIssues.find((i) => i.id === id) ?? dueIssues.find((i) => i.id === id) ?? openIssuesRef.current.find((i) => i.id === id)
      if (!current) return
      const done = !current.done
      upsertIssue({ ...current, done })
      try {
        // Prin coada per-id (`enqueueWrite`, mai sus): `undoRecurrence` poate
        // avea o scriere pe ACEST id încă în zbor.
        const saved = await enqueueWrite(writeQueue.current, id, () => repository.updateIssue(id, { done }))
        upsertIssue(saved)
        // Saltul e recunoscut după rezultat, nu ghicit dinainte — vezi
        // `didJumpOnComplete` pentru motiv și teste.
        if (didJumpOnComplete(done, current.dueAt, saved)) {
          // Un singur toast de anulare: cel al unei acțiuni din listă se
          // închide ca expirat (o ștergere amânată pleacă acum).
          const old = undoRef.current
          undoRef.current = null
          setUndoEntry(null)
          old?.expire?.()
          setRecurrenceUndo({ id, label: jumpNotice(saved.dueAt!), dueAt: current.dueAt, remindAt: current.remindAt, snoozedFrom: current.snoozedFrom ?? null })
        }
      } catch (e) {
        upsertIssue(current)
        setError(errorMessage(e))
      }
    },
    [allIssues, dueIssues, upsertIssue],
  )

  const clearRecurrenceUndo = useCallback(() => setRecurrenceUndo(null), [])

  const undoRecurrence = useCallback(async () => {
    const u = recurrenceUndo
    if (!u) return
    setRecurrenceUndo(null)
    try {
      // `done` merge false → false (rândul e deja `false` din răspunsul care a
      // detectat saltul): trigger-ul de recurență se uită la o tranziție
      // false → true, deci anularea nu re-declanșează saltul.
      //
      // Prin aceeași coadă per-id ca `toggleDone` (`enqueueWrite`, la nivel de
      // modul): fără ea, o bifă → ANULEAZĂ → bifă din nou, repede, ar putea
      // lăsa scrierea asta să ajungă DUPĂ cea de-a doua bifă și să rescrie
      // tăcut peste ea — anularea n-are ecou optimist care să trădeze pe
      // ecran că e încă în zbor, așa cum are `toggleDone` prin `upsertIssue`
      // de mai sus.
      const saved = await enqueueWrite(writeQueue.current, u.id, () =>
        repository.updateIssue(u.id, { dueAt: u.dueAt, remindAt: u.remindAt, snoozedFrom: u.snoozedFrom, done: false }),
      )
      upsertIssue(saved)
    } catch (e) {
      setError(errorMessage(e))
    }
  }, [recurrenceUndo, upsertIssue])

  const createIssue = useCallback(
    async (input: NewIssue) => {
      const created = await repository.createIssue(input)
      // Ecoul provizoriu poate fi deja depășit: golirea a primit numărul real
      // între răspunsul repository-ului și rândul ăsta, iar evenimentul de
      // remapare a găsit lista fără tichet. Pus acum, `HZ-~…` ar rămâne lângă
      // `HZ-13` până la refresh — evenimentul `issue` l-a adus deja pe cel real.
      const real = repository.sync?.resolveId(created.id) ?? created.id
      if (real !== created.id) return { ...created, id: real }
      upsertIssue(created)
      return created
    },
    [upsertIssue],
  )

  const updateIssue = useCallback(
    async (id: string, raw: Partial<Issue>) => {
      const cur = allIssuesRef.current.find((i) => i.id === id)
      const before = cur?.assigneeId ?? null
      // Mementoul sau scadența schimbate de mână golesc baza amânării (`planPatch`).
      const patch = planPatch(cur ?? dueIssuesRef.current.find((i) => i.id === id) ?? openIssuesRef.current.find((i) => i.id === id), raw)
      // Prin coada per-id, ca `toggleDone`: foaia de tichet de pe telefon
      // salvează singură (textul după o pauză, jetoanele imediat), deci o
      // bifă și un titlu pot fi în zbor pe același tichet deodată. Fără
      // coadă, un răspuns mai lent ar ajunge al doilea și ar rescrie peste.
      const saved = await enqueueWrite(writeQueue.current, id, () => repository.updateIssue(id, patch))
      upsertIssue(saved)
      // `reconcileInbox` pune deja rândul la locul lui instantaneu; asta cere
      // doar momentele firului (ora, bulina), pe care instantaneul local nu
      // le are. Numai la o SCHIMBARE reală de assignee — formularul trimite
      // `assigneeId` la fiecare salvare, și n-are rost o interogare pe toate
      // proiectele pentru o virgulă din titlu. Best-effort, ca la `Thread`.
      if ((saved.assigneeId ?? null) !== before) void loadInbox()
    },
    [upsertIssue, loadInbox],
  )

  const deleteIssue = useCallback(async (id: string) => {
    await repository.deleteIssue(id)
    // `dueRaw` nu trece prin upsertIssue, deci ștergerea trebuie curățată și
    // aici — altfel sarcina ar rămâne în listele inteligente până la refresh.
    setDueRaw((prev) => prev.filter((i) => i.id !== id))
    setOpenRaw((prev) => prev.filter((i) => i.id !== id))
    // Idem `inboxRaw`: un tichet șters n-are cum să mai fie reconciliat
    // (`reconcileInbox` păstrează rândurile fără tichet încărcat, ca să nu
    // golească proiectele neîncărcate), deci se scoate explicit.
    setInboxRaw((prev) => prev.filter((r) => r.issueId !== id))
    setAllIssues((prev) =>
      prev
        .filter((i) => i.id !== id)
        .map((i) => (i.deps?.includes(id) ? { ...i, deps: i.deps.filter((d) => d !== id) } : i)),
    )
    // Doar dacă e CHIAR tichetul din toast: o ștergere fără legătură (alt
    // rând, altă listă) n-are voie să înghită un pas de anulare care e încă
    // valid. `recurrenceUndoRef`, nu `recurrenceUndo` direct, ca funcția să nu
    // fie recreată la fiecare toast — vezi `allIssuesRef` mai sus, același
    // motiv.
    if (recurrenceUndoRef.current?.id === id) setRecurrenceUndo(null)
  }, [])

  const moveIssue = useCallback(async (id: string, targetProjectId: string) => {
    const moved = await repository.moveIssue(id, targetProjectId)
    // Pe ID-ul vechi nu mai există nimic: nu doar `allIssues` (proiectul), ci
    // și pozele transversale, care nu trec prin `upsertIssue`. Tichetul nou
    // intră în `allIssues`, deci listele derivate (`dueIssues`, `openIssues`,
    // `byId` după ce proiectul țintă e cel deschis) îl văd imediat.
    const swap = (xs: Issue[]) => (xs.some((i) => i.id === id) ? xs.map((i) => (i.id === id ? moved : i)) : xs)
    setAllIssues((prev) => [...prev.filter((i) => i.id !== id && i.id !== moved.id), moved])
    setDueRaw(swap)
    setOpenRaw(swap)
    setInboxRaw((prev) => prev.map((r) => (r.issueId === id
      ? { ...r, issueId: moved.id, projectId: moved.projectId, assigneeId: moved.assigneeId }
      : r)))
    if (recurrenceUndoRef.current?.id === id) setRecurrenceUndo(null)
    // Numerele din sertar, firul, „Ale mele" (persoana poate fi scoasă de
    // server): o rundă completă, ca după o reconectare.
    void refreshRef.current()
    return moved
  }, [])

  const deleteIssues = useCallback(async (ids: string[]) => {
    if (ids.length === 0) return
    await repository.deleteIssues(ids)
    const gone = new Set(ids)
    setDueRaw((prev) => prev.filter((i) => !gone.has(i.id)))
    setOpenRaw((prev) => prev.filter((i) => !gone.has(i.id)))
    setInboxRaw((prev) => prev.filter((r) => !gone.has(r.issueId)))
    setAllIssues((prev) =>
      prev
        .filter((i) => !gone.has(i.id))
        .map((i) => (i.deps?.some((d) => gone.has(d)) ? { ...i, deps: i.deps.filter((d) => !gone.has(d)) } : i)),
    )
    // Idem `deleteIssue`: golește doar dacă setul șters conține tichetul din
    // toast, nu la orice ștergere în bloc.
    if (recurrenceUndoRef.current && gone.has(recurrenceUndoRef.current.id)) setRecurrenceUndo(null)
  }, [])

  const applyWrites = useCallback(
    async (raw: { id: string; patch: Partial<Issue> }[]) => {
      const now = new Date()
      // `planPatch`: „Mâine" din listă e o reprogramare, nu o amânare. Anularea ei
      // (`snapshot`) își aduce singură `snoozedFrom`, deci rămâne neatinsă.
      const find = (id: string) => allIssuesRef.current.find((i) => i.id === id) ?? dueIssuesRef.current.find((i) => i.id === id) ?? openIssuesRef.current.find((i) => i.id === id)
      const writes = raw.map((w) => ({ id: w.id, patch: planPatch(find(w.id), w.patch) }))
      // Starea de dinainte, din poza curentă: o sarcină dintr-un proiect
      // nedeschis trăiește doar în `dueIssues`, ca la `toggleDone`.
      const before = new Map<string, Issue>()
      for (const w of writes) {
        const cur = allIssuesRef.current.find((i) => i.id === w.id) ?? dueIssuesRef.current.find((i) => i.id === w.id) ?? openIssuesRef.current.find((i) => i.id === w.id)
        if (!cur) continue
        before.set(w.id, cur)
        upsertIssue(applyIssuePatch(cur, w.patch, now))
      }
      const results = await Promise.allSettled(
        writes.map((w) => enqueueWrite(writeQueue.current, w.id, () => repository.updateIssue(w.id, w.patch))),
      )
      const saved: Issue[] = []
      let failed = 0
      results.forEach((r, i) => {
        if (r.status === 'fulfilled') { saved.push(r.value); upsertIssue(r.value) } else {
          failed++
          const prev = before.get(writes[i].id)
          if (prev) upsertIssue(prev)
        }
      })
      if (failed) {
        const first = results.find((r) => r.status === 'rejected') as PromiseRejectedResult
        setError(errorMessage(first.reason))
      }
      // Ca la `updateIssue`: „Ale mele" se reîmprospătează doar la o pasă.
      if (writes.some((w) => 'assigneeId' in w.patch)) void loadInbox()
      return { saved, failed }
    },
    [upsertIssue, loadInbox],
  )

  const hideIssues = useCallback((ids: string[]) => {
    setHiddenIds((prev) => new Set([...prev, ...ids]))
  }, [])
  const unhideIssues = useCallback((ids: string[]) => {
    setHiddenIds((prev) => {
      const next = new Set(prev)
      for (const id of ids) next.delete(id)
      return next
    })
  }, [])

  const setUndo = useCallback((e: UndoEntry | null) => {
    undoRef.current = e
    setUndoEntry(e)
  }, [])
  const expireUndo = useCallback(() => {
    const e = undoRef.current
    setUndo(null)
    e?.expire?.()
  }, [setUndo])
  const offerUndo = useCallback((entry: Omit<UndoEntry, 'seq'>) => {
    // O singură fereastră de anulare: cea veche se închide ca expirată (o
    // ștergere amânată pleacă acum), nu se pierde în tăcere.
    const old = undoRef.current
    undoSeq.current += 1
    setUndo({ ...entry, seq: undoSeq.current })
    setRecurrenceUndo(null)
    old?.expire?.()
  }, [setUndo])
  const takeUndo = useCallback(() => {
    const e = undoRef.current
    setUndo(null)
    e?.undo()
  }, [setUndo])

  // O ștergere amânată nu trebuie să se piardă când pagina se ascunde (tab
  // schimbat, aplicație trimisă în fundal): fereastra se închide acolo. Dacă
  // aplicația e omorâtă înainte, sarcina pur și simplu nu se șterge.
  useEffect(() => {
    const flush = () => { if (document.visibilityState === 'hidden') expireUndo() }
    const onHide = () => expireUndo()
    document.addEventListener('visibilitychange', flush)
    window.addEventListener('pagehide', onHide)
    return () => {
      document.removeEventListener('visibilitychange', flush)
      window.removeEventListener('pagehide', onHide)
    }
  }, [expireUndo])

  const createObstacle = useCallback(
    async (input: Omit<NewObstacle, 'projectId'>) => {
      if (!projectId) return null
      const created = await repository.createObstacle({ ...input, projectId })
      setAllObstacles((prev) => [...prev, created])
      // `issueIds` de la creare nu se întorc în `created` (nu fac parte din
      // formatul `Obstacle`) — legătura locală se adaugă separat, ca UI-ul
      // să nu aștepte un refresh ca să vadă tichetele deja blocate.
      if (input.issueIds?.length) {
        const links = input.issueIds
        setAllObstacleLinks((prev) => [...prev, ...links.map((issueId) => ({ obstacleId: created.id, issueId }))])
      }
      return created
    },
    [projectId],
  )

  const updateObstacle = useCallback(
    async (id: string, patch: Partial<Obstacle>) => {
      if (patch.deps) {
        // Ciclul se refuză aici, nu în motor: openObstacles e chemat la fiecare
        // randare și n-are voie să arunce pe date deja salvate.
        const prospective = obstacles.map((o) => (o.id === id ? { ...o, deps: patch.deps! } : o))
        const cycle = detectObstacleCycle(prospective)
        if (cycle) throw new Error(`Dependență circulară între obstacole: ${cycle.join(' → ')}`)
      }
      const updated = await repository.updateObstacle(id, patch)
      setAllObstacles((prev) => prev.map((o) => (o.id === id ? updated : o)))
    },
    [obstacles],
  )

  const deleteObstacle = useCallback(async (id: string) => {
    await repository.deleteObstacle(id)
    // La fel ca `deleteIssue`: obstacolul dispare, legăturile lui la tichete
    // dispar, și se scoate din `deps`-urile celorlalte obstacole — serverul
    // face toate trei, starea locală trebuie să oglindească toate trei.
    setAllObstacles((prev) =>
      prev
        .filter((o) => o.id !== id)
        .map((o) => (o.deps.includes(id) ? { ...o, deps: o.deps.filter((d) => d !== id) } : o)),
    )
    setAllObstacleLinks((prev) => prev.filter((l) => l.obstacleId !== id))
  }, [])

  const setObstacleIssues = useCallback(async (obstacleId: string, issueIds: string[]) => {
    await repository.setObstacleIssues(obstacleId, issueIds)
    setAllObstacleLinks((prev) => [
      ...prev.filter((l) => l.obstacleId !== obstacleId),
      ...issueIds.map((issueId) => ({ obstacleId, issueId })),
    ])
  }, [])

  const setIssueObstacles = useCallback(async (issueId: string, obstacleIds: string[]) => {
    await repository.setIssueObstacles(issueId, obstacleIds)
    setAllObstacleLinks((prev) => [
      ...prev.filter((l) => l.issueId !== issueId),
      ...obstacleIds.map((obstacleId) => ({ obstacleId, issueId })),
    ])
  }, [])

  const byId = useMemo(() => indexById(issues), [issues])
  const layers = useMemo(() => {
    try {
      return computeLayers(issues, activeWave)
    } catch (e) {
      if (e instanceof DependencyCycleError) {
        setError(`Ciclu de dependențe: ${e.cycle.join(' → ')}. Scoate una dintre legături.`)
      } else {
        setError(errorMessage(e))
      }
      return {}
    }
  }, [issues, activeWave])

  const blockedByObstacle = useMemo(
    () => blockedBy(issues, obstacles, obstacleLinks),
    [issues, obstacles, obstacleLinks],
  )

  const obstaclesOf = useCallback(
    (issueId: string) => {
      const ids = new Set(obstacleLinks.filter((l) => l.issueId === issueId).map((l) => l.obstacleId))
      return obstacles.filter((o) => ids.has(o.id))
    },
    [obstacles, obstacleLinks],
  )

  const issuesOf = useCallback(
    (obstacleId: string) => {
      const ids = new Set(obstacleLinks.filter((l) => l.obstacleId === obstacleId).map((l) => l.issueId))
      return issues.filter((i) => ids.has(i.id))
    },
    [issues, obstacleLinks],
  )

  const stateOf = useCallback((id: string) => deriveState(byId[id], byId), [byId])
  const unblockedBy = useCallback((id: string) => unblocks(id, issues), [issues])
  // Doar proiectele încărcate integral au un procent care înseamnă ceva; vezi
  // `loadedProjects`. Pentru restul, 0 e onest (și e ce arăta și înainte, când
  // `allIssues` conținea numai proiecte încărcate complet).
  const completion = useCallback(
    (pid: string) =>
      loadedProjects.has(pid) ? projectCompletion(allIssues.filter((i) => i.projectId === pid)) : 0,
    [allIssues, loadedProjects],
  )
  const themeOf = useCallback((key: string) => themes.find((t) => t.key === key), [themes])

  const value: HorizontalState = {
    loading,
    refreshing,
    syncStatus,
    error,
    reportError: setError,
    refresh,
    projects,
    project,
    waves,
    themes,
    issues,
    issuesLoadedFor,
    issuesLoadFailedFor,
    activeWave,
    smartLists,
    dueIssues,
    dueLoaded,
    openIssues,
    openLoaded,
    openCountByProject,
    progress,
    myUserId,
    pins,
    pin,
    unpin,
    movePins,
    savedFilters,
    filtersLoaded,
    filterContext,
    filterCounts,
    createSavedFilter,
    updateSavedFilter,
    deleteSavedFilter,
    assignees,
    projectMembers,
    ensureAssigneeForMember,
    obstacles,
    obstacleLinks,
    myAssigneeId,
    assigneeShort,
    inbox,
    inboxLoaded,
    markInboxSeen,
    refreshInbox: loadInbox,
    selectProject,
    setActiveWave,
    createProject,
    updateProject,
    deleteProject,
    reorderProjects,
    createAssignee,
    createSprint,
    renameWave,
    reorderWaves,
    deleteWave,
    archivedWaves,
    archiveWave,
    createTheme,
    updateTheme,
    deleteTheme,
    toggleDone,
    recurrenceUndo,
    undoRecurrence,
    clearRecurrenceUndo,
    createIssue,
    updateIssue,
    deleteIssue,
    moveIssue,
    deleteIssues,
    upsertIssue,
    applyWrites,
    hideIssues,
    unhideIssues,
    hiddenIds,
    undoEntry,
    offerUndo,
    takeUndo,
    expireUndo,
    createObstacle,
    updateObstacle,
    deleteObstacle,
    setObstacleIssues,
    setIssueObstacles,
    byId,
    layers,
    stateOf,
    unblockedBy,
    completion,
    themeOf,
    blockedByObstacle,
    obstaclesOf,
    issuesOf,
  }
  return <Ctx.Provider value={value}>{children}</Ctx.Provider>
}

export function useHorizontal(): HorizontalState {
  const ctx = useContext(Ctx)
  if (!ctx) throw new Error('useHorizontal must be used within HorizontalProvider')
  return ctx
}
