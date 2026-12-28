import { useState, useEffect, useRef, useCallback, useMemo } from 'react'
import { flushSync } from 'react-dom'
import { useAuth } from './auth'
import { useCanWrite, useSidebarCollapsed, useWritableProjects, useNarrow, useMediaQuery } from './hooks'
import { HorizontalProvider, useHorizontal } from './store'
import { UIProvider, useUI } from './ui'
import { Login } from './components/Login'
import { ProjectDetail, type Tab } from './components/ProjectDetail'
import { ProgressPie } from './components/ProgressPie'
import { SheetHost } from './components/SheetHost'
import { Sidebar } from './components/Sidebar'
import { newWindowOpener } from './lib/newWindow'
import { QuickSearch } from './components/QuickSearch'
import { isSearchShortcut } from './lib/searchShortcut'
import { UsersView } from './components/UsersView'
import { SmartListView, SMART_LISTS, smartListDueAt, type SmartListKind } from './components/SmartListView'
import type { QuickCtx } from './lib/quickDraft'
import { InboxView } from './components/InboxView'
import { InfoPanel } from './components/InfoPanel'
import { Toast } from './components/Toast'
import { deepLinkNotice, parseTicketPath, resolveTicketProject, ticketPath } from './lib/deepLink'
import type { Project } from './lib/types'
import { Icon } from './components/Icon'
import { NativeBridge } from './components/NativeBridge'
import { repository } from './data'
import { syncLabel } from './lib/syncLabel'
import { drawerSwipe, EDGE_PX, lockAxis, type Axis } from './lib/swipe'
import { Drawer } from './components/Drawer'
import { preloadEditor } from './components/DescField'
import { planOpen, type OpenPlan } from './lib/openEarly'
import { FilterView } from './components/FilterView'
import { FILTER_DELETED_EVENT, OPEN_FILTER_EVENT } from './components/FilterForm'
import { OPEN_USERS_EVENT } from './components/AppSettings'
import { GO_TODAY_EVENT } from './lib/androidBridge'
import { describeRules } from './lib/savedFilters'
import { dayOffset, startOfLocalDay, weekCrumb } from './lib/schedule'
import { useTheme } from './theme'
import type { NavTarget } from './components/NavMenu'
import { TaskActionsProvider, useTaskActions } from './components/TaskActions'
import { SelectionBar, SelectionHeader } from './components/SelectionChrome'
import { GoToPalette, type GoTarget } from './components/GoToPalette'
import { useKeyDispatcher, useVim, VimProvider, VimStatus } from './vim'
import { appHistory } from './lib/historyPort'
import { isPane, seedPane, viewStore } from './lib/pane'
import { clearSplit, loadSplit, OPEN_SPLIT_EVENT, saveSplit, seedFor, SPLIT_MIN_QUERY, type SplitState } from './lib/splitState'
import { SplitHost } from './components/SplitHost'
import { ServiceWorkerBridge } from './components/ServiceWorkerBridge'
import { PaneBar, postPaneAdopt, postPaneClose, postToggleSidebar, usePaneLink } from './components/PaneLink'
import type { NavAction, PaneRoute } from './lib/paneProtocol'

/**
 * Puntea dintre coada offline și ce nu ține de store: foaia deschisă și URL-ul.
 * Un tichet creat offline, deschis, are în bară `/HZ-~…`; la sincronizare
 * primește `/HZ-13`, fără navigare (replaceState, nu push — nu e un pas nou în
 * istoric, e același tichet).
 */
function SyncBridge() {
  const { renameIssueId } = useUI()
  useEffect(() => {
    return repository.sync?.subscribe((e) => {
      if (e.type !== 'remap') return
      renameIssueId(e.from, e.to)
      if (appHistory.pathname === ticketPath(e.from)) {
        appHistory.replaceState(appHistory.state, ticketPath(e.to))
      }
    })
  }, [renameIssueId])
  return null
}

/**
 * Un ID provizoriu din bară, tradus pe cel real dacă între timp s-a sincronizat.
 * Fără înveliș offline (modul local) e identitatea.
 */
const resolveIssueId = (id: string) => repository.sync?.resolveId(id) ?? id

const DAYS_FULL = ['duminică', 'luni', 'marți', 'miercuri', 'joi', 'vineri', 'sâmbătă']
const MON_FULL = ['ianuarie', 'februarie', 'martie', 'aprilie', 'mai', 'iunie', 'iulie', 'august', 'septembrie', 'octombrie', 'noiembrie', 'decembrie']

/** Subtitlul unei liste inteligente: ziua ei, sau intervalul „7 zile". */
function smartCrumb(kind: SmartListKind, now: Date): string {
  if (kind === 'week') return weekCrumb(now)
  return `${DAYS_FULL[now.getDay()]}, ${now.getDate()} ${MON_FULL[now.getMonth()]}`
}

function Header({ onNewIssue, onNewTask, onSearch, onRefresh, onInfo, canWrite, smartList, onDrawer, sidebarCollapsed, onToggleSidebar, inbox = false, filterId = null }: { onNewIssue: () => void; /** „+ Task” dintr-o listă de zi: rândul de captură. */ onNewTask: () => void; onSearch: () => void; onRefresh: () => void; onInfo: () => void; canWrite: boolean; smartList: SmartListKind | null; /** ☰ de pe telefon: sertarul de navigare. */ onDrawer: () => void; sidebarCollapsed: boolean; onToggleSidebar: () => void; /** „Ale mele" — opțional, ca vechile call-site-uri (fără el) să rămână valide. */ inbox?: boolean; /** Filtrul salvat de pe ecran. */ filterId?: string | null }) {
  const { project, refreshing, syncStatus, savedFilters, filterCounts, projects, assignees, progress } = useHorizontal()
  const filter = filterId ? savedFilters.find((f) => f.id === filterId) ?? null : null
  const syncText = syncLabel(syncStatus)
  const headRef = useRef<HTMLElement>(null)
  // Telefon: derulat, titlul mare urcă mic pe rândul butoanelor. Clasa se pune
  // direct pe element — o stare React ar randa antetul la fiecare derulare.
  // Praguri diferite la dus și la întors, fiindcă strângerea lungește lista.
  useEffect(() => {
    const head = headRef.current
    const main = head?.parentElement?.querySelector('main')
    if (!head || !main) return
    const on = () => {
      const small = head.classList.contains('small')
      if (!small && main.scrollTop > 60 && main.scrollHeight - main.clientHeight > 220) head.classList.add('small')
      else if (small && main.scrollTop < 4) head.classList.remove('small')
    }
    main.addEventListener('scroll', on, { passive: true })
    return () => main.removeEventListener('scroll', on)
  }, [])
  const list = smartList ? SMART_LISTS.find((s) => s.kind === smartList) : null
  // Cromul de proiect (progres, „+ Tichet", căutare, setări) e legat de
  // proiectul DESCHIS ca ecran, nu de orice proiect încărcat în store. O pasă
  // deschisă din „Ale mele" încarcă proiectul ei ca să meargă formularul —
  // fără gardă, antetul arăta „+ Tichet”/căutare/setări ale proiectului STRĂIN
  // peste un ecran care n-are treabă cu el.
  // La fel pe un filtru: proiectul din store e al tichetului docat.
  const projectChrome = inbox || filterId || smartList ? null : project
  const filterCrumb = filter
    ? describeRules(filter.rules, {
      project: (id) => projects.find((p) => p.id === id)?.name,
      person: (id) => assignees.find((a) => a.id === id)?.name,
    })
    : ''
  return (
    <header
      ref={headRef}
      className={projectChrome ? 'proj' : undefined}
      style={projectChrome?.accent ? ({ ['--pc' as string]: projectChrome.accent }) : undefined}
    >
      {/* Comutatorul sidebar-ului: primul în header, fiindcă pe desktop `.back`
          și logo-ul sunt ascunse — el ocupă colțul din care oricum pornește
          navigarea. Ascuns sub 900px de CSS: acolo nu există sidebar. */}
      <button
        className="header-sidebar-btn"
        onClick={onToggleSidebar}
        aria-pressed={sidebarCollapsed}
        aria-label={sidebarCollapsed ? 'Arată bara laterală' : 'Ascunde bara laterală'}
        title={sidebarCollapsed ? 'Arată bara laterală ([)' : 'Ascunde bara laterală ([)'}
      >
        <Icon name="sidebar" size={15} />
      </button>
      {/* Pe telefon colțul ăsta e mereu ☰, și în proiect: un proiect se
          deschide din sertar, iar părintele lui în istoric e „Azi" (vezi
          `goProject`), deci o săgeată „înapoi la proiecte" ar fi promis un loc
          care nu mai e în spatele lui. Ascuns peste 900px — acolo e sidebar-ul. */}
      <button className="header-drawer-btn" onClick={onDrawer} aria-label="Meniu" title="Meniu">
        <Icon name="drawer" size={20} />
      </button>
      {/* Pe telefon titlul stă pe al doilea rând, mare, sub butoane („Senin");
          pe desktop rămâne în rândul lor. */}
      <div className="htxt">
        <div className="hd-title">
          <div className={`logo ${inbox ? 'people' : list ? list.icon : ''}`}>
            {inbox ? <Icon name="people" size={26} />
              : list ? <Icon name={list.icon} size={26} />
              : filterId ? <Icon name={filter?.icon ?? 'filter'} size={24} />
              : projectChrome ? <ProgressPie project={projectChrome} pct={progress[projectChrome.id] ?? 0} size="big" inboxSize={26} />
              : <Icon name="people" size={24} />}
          </div>
          <h1>
            {inbox ? 'Ale mele' : list ? list.label : filterId ? filter?.name ?? 'Filtru' : projectChrome ? projectChrome.name : 'Horizontal'}
            {filter && filterCounts[filter.id] > 0 && <span className="hcount">{filterCounts[filter.id]}</span>}
          </h1>
        </div>
        <div className="crumb" title={projectChrome?.description || undefined}>
          {inbox ? 'Ce ți-a pasat cineva.' : list ? smartCrumb(list.kind, new Date()) : filterId ? filterCrumb : projectChrome ? projectChrome.description : 'Conturi și acces'}
        </div>
      </div>
      {/* Vederile proiectului (portal din `ProjectDetail`). */}
      <div id="hd-nav" />
      <div className="hd-acts">
      {/* Not gated on canWrite, unlike its neighbours: searching changes
          nothing, so a read-only member must be able to do it. */}
      {(
        <button className="header-search-btn" onClick={onSearch} aria-label="Caută tichet" title="Caută tichet (Ctrl+K)">
          <Icon name="search" size={15} />
        </button>
      )}
      {/* Tăcut când totul e sincronizat: absența e informația. */}
      {syncText && <span className="sync-status" role="status">{syncText}</span>}
      {/* Fără el, panoul de referință ar exista doar pentru cine are tastatură —
          adică pentru nimeni pe telefon, unde sidebar-ul e ascuns. */}
      <button className="header-info-btn" onClick={onInfo} aria-label="Referință" title="Referință (Ctrl+,)">
        <Icon name="help" size={15} />
      </button>
      <button
        className={`header-refresh-btn${refreshing ? ' is-refreshing' : ''}`}
        onClick={onRefresh}
        aria-label="Reîncarcă"
        aria-busy={refreshing}
      >
        <Icon name="refresh" size={15} />
      </button>
      <div id="hd-tools" />
      {/* Același buton, în același loc, pe orice ecran unde se poate adăuga. */}
      {(smartList || (projectChrome && canWrite)) && (
        <button className="header-new-btn" onClick={smartList ? onNewTask : onNewIssue} title="Task nou (C)">
          <Icon name="add" size={16} /> Task
        </button>
      )}
      </div>
    </header>
  )
}

/**
 * Bara de jos, numai pe telefon (vezi `.tabbar` în styles.css). Pe mobil
 * sidebar-ul e ascuns, deci fără ea listele inteligente n-ar avea drum.
 *
 * Trei tab-uri: „+" a ieșit din bară (o bară de navigație spune UNDE ești, nu
 * CE faci — acțiunea e butonul plutitor), iar „Proiecte" a intrat în sertar
 * (☰). Bara ține ce e zilnic; proiectele, Inbox-ul și filtrele stau în sertar,
 * cu fixările lor în rândul de sus.
 *
 * „Ale mele" își ia singur numărul de necitite din store — la fel cum Header
 * își ia `smartLists` singur — ca Shell să nu care încă un prop prin bară.
 */
function TabBar({ screen, onScreen }: {
  screen: Screen | null
  onScreen(s: Screen): void
}) {
  const { inbox } = useHorizontal()
  const inboxTotal = inbox.fresh.length + inbox.rest.length
  return (
    <nav className="tabbar">
      <button className={screen === 'today' ? 'on' : ''} onClick={() => onScreen('today')} data-tab="today">
        <span className="tb-ico"><Icon name="today" size={21} /></span>Azi
      </button>
      <button className={screen === 'week' ? 'on' : ''} onClick={() => onScreen('week')} data-tab="week">
        <span className="tb-ico"><Icon name="list" size={21} /></span>7 zile
      </button>
      <button className={screen === 'inbox' ? 'on' : ''} onClick={() => onScreen('inbox')} data-tab="inbox">
        <span className="tb-ico">
          <Icon name="people" size={21} />
          {inbox.fresh.length > 0 && <span className="tb-badge" title={`${inbox.fresh.length} necitite`}>{inbox.fresh.length}</span>}
        </span>
        {/* Totalul deschiselor de pe mine, mereu (gri); necititele sunt bulina roșie de sus. */}
        <span>Ale mele{inboxTotal > 0 && <span className="tb-count">{inboxTotal}</span>}</span>
      </button>
    </nav>
  )
}

/** Adâncimea intrării curente din istoric, din history.state. */
const readDepth = () => (appHistory.state as { hzDepth?: number } | null)?.hzDepth ?? 0

const LAST_VIEW_KEY = 'horizontal:last-view'
/**
 * „Tabul ăsta a mai fost pornit o dată." `sessionStorage`, nu `localStorage`:
 * supraviețuiește unui reload, dar moare cu fila/aplicația închisă — exact
 * linia dintre „deschid aplicația" și „pagina s-a reîncărcat sub mine".
 * Deschiderea aterizează pe „Azi"; un reload (inclusiv cel prin care `pwa.ts`
 * aplică un build nou la revenirea în tab) se întoarce unde erai.
 */
const SESSION_KEY = 'horizontal:session-started'

/**
 * Ecranul din spatele bării de jos / sidebar. „Ale mele" NU e un
 * `SmartListKind`: un al patrulea `kind` acolo ar trece de typecheck și ar
 * strica trei lucruri deodată — ecranul ar aștepta `dueLoaded` (o încărcare de
 * scadențe care nu-l privește), ar cere un `defaultDueAt` pentru `QuickAdd` pe
 * un ecran care n-are zi, și ar primi FAB-ul de adăugare rapidă, unde crearea
 * unei sarcini n-are sens. `smartList` (mai jos, în `Shell`) se derivă din
 * `screen`, ca `Header`/`Sidebar`/`SmartListView` să rămână neatinse.
 */
type Screen = SmartListKind | 'inbox' | FilterScreen
/**
 * Un filtru salvat ca ecran. Tot un `kind` separat, ca „Ale mele", nu un
 * `SmartListKind`: n-are zi (deci nici `dueLoaded`, nici FAB, nici rând de
 * captură). Id-ul stă în nume, ca `/` + `hzScreen` să poarte tot ecranul.
 */
type FilterScreen = `filter:${string}`
const filterScreen = (id: string): FilterScreen => `filter:${id}`
const filterIdOf = (s: string | null | undefined): string | null => (s?.startsWith('filter:') && s.length > 7 ? s.slice(7) : null)
const isScreen = (v: string | null | undefined): v is Screen =>
  v === 'inbox' || v === 'today' || v === 'week' || filterIdOf(v) !== null
/**
 * Un ecran memorat (`LAST_VIEW_KEY`, `hzScreen`) → ecranul de azi. „Mâine" a
 * fost o listă până pe 2026-10-14; o stare veche `'tomorrow'` aterizează pe
 * „7 zile", care începe exact cu ziua de mâine.
 */
const toScreen = (v: string | null | undefined): Screen | null =>
  v === 'tomorrow' ? 'week' : isScreen(v) ? v : null
/**
 * Ce ecran arată o intrare de istoric pe `/` (`history.state.hzScreen`).
 * `/` e URL-ul tuturor tab-urilor de sus, deci fără marcaj un Back n-ar avea
 * de unde ști pe ce tab aterizează. `users` = „Utilizatori” (din rotița de
 * setări). Lista „Toate proiectele" (`projects`) a dispărut pe 2026-10-15:
 * proiectele stau oricum în bara laterală / sertar; o intrare veche marcată
 * `projects` aterizează pe „Azi".
 */
type TopScreen = Screen | 'users'
const readTopScreen = (): TopScreen | null => {
  const v = (appHistory.state as { hzScreen?: string } | null)?.hzScreen
  return v === 'users' ? v : v === 'projects' ? 'today' : toScreen(v)
}

/** `smart:today` → `today`, `smart:filter:<id>` → `filter:<id>`. Orice altceva → null. */
function parseLastView(raw: string | null): Screen | null {
  const kind = raw?.startsWith('smart:') ? raw.slice(6) : null
  return toScreen(kind)
}

const slugify = (name: string) =>
  name.toLowerCase().replace(/\s+/g, '-').replace(/[^a-z0-9-]/g, '').replace(/-+/g, '-').replace(/^-|-$/g, '')

function Shell({ onSplit }: { onSplit?: (s: SplitState) => void }) {
  const { loading, error, project, projects, issuesLoadedFor, issuesLoadFailedFor, byId, dueIssues, openIssues, selectProject, refresh, inbox, recurrenceUndo, undoRecurrence, clearRecurrenceUndo, activeWave, setActiveWave, undoEntry, takeUndo, expireUndo } = useHorizontal()
  const ta = useTaskActions()
  // Pentru `onPop`, care se atașează rar: stratul de închis e cel de ACUM.
  const taRef = useRef(ta)
  taRef.current = ta
  const { openNewIssue, openNewProject, openAppSettings, openFilterForm, openIssue, closeSheet, pushSheet, sheet, ticketId, dockedIssueId, canDock, toast, clearToast, showToast, isDockedDirty, subscribeDockedDirty, nudgeSave } = useUI()
  const { vim: vimOn } = useTheme()
  // Stabil peste randări nelegate de toast: `recurrenceUndo` (din store, un
  // `useState`) nu-și schimbă identitatea decât când SE SCHIMBĂ toast-ul, deci
  // memoizarea aici ține `toastAction` la același obiect exact atunci când
  // `Toast` n-are voie să-și reia cronometrul de 6s. Reparația reală e în
  // `Toast.tsx` (efectul depinde de `hasAction`, nu de identitate) — asta e
  // apărarea suplimentară, ca cei doi să fie de acord și ca un viitor
  // consumator al lui `action` care COMPARĂ identitatea (React.memo, alt
  // efect) să nu reintroducă exact bug-ul reparat acolo.
  const toastAction = useMemo(
    () => (undoEntry ? { label: 'ANULEAZĂ', onClick: takeUndo }
      : recurrenceUndo ? { label: 'ANULEAZĂ', onClick: undoRecurrence } : undefined),
    [undoEntry, takeUndo, recurrenceUndo, undoRecurrence],
  )
  const { isAdmin } = useAuth()
  const canWrite = useCanWrite()
  // Sursa dreptului de a crea într-o listă inteligentă, unde nu există proiect
  // deschis pe care `canWrite` să se pronunțe.
  const writableProjects = useWritableProjects()
  // Într-un panou bara laterală e a gazdei: comutatorul o cere prin mesaj,
  // iar starea vine înapoi în `peer` (`panePeer`, mai jos).
  const [ownSidebarCollapsed, toggleOwnSidebar] = useSidebarCollapsed()
  const [hostSidebarCollapsed, setHostSidebarCollapsed] = useState(false)
  const sidebarCollapsed = isPane() ? hostSidebarCollapsed : ownSidebarCollapsed
  const toggleSidebar = isPane() ? postToggleSidebar : toggleOwnSidebar
  const [showUsers, setShowUsers] = useState(false)
  const showUsersRef = useRef(showUsers)
  showUsersRef.current = showUsers
  /**
   * Ecranul „peste listă" deschis — o listă inteligentă sau „Ale mele". Ca
   * `showUsers`, e un strat peste conținut care NU deține URL-ul: mașinăria de
   * mai jos e scrisă în jurul a două stări (proiect, ticket) și nu merită
   * atinsă pentru asta. Ce contează practic — PWA-ul să se deschidă unde ai
   * rămas — se rezolvă cu `last-view`.
   *
   * `smartList` se derivă de aici, ca `Header`/`Sidebar`/`SmartListView` să
   * rămână neatinse: pentru ele, „Ale mele" pur și simplu nu există.
   */
  const [screen, setScreen] = useState<Screen | null>(null)
  const filterId = filterIdOf(screen)
  const smartList: SmartListKind | null = screen === 'today' || screen === 'week' ? screen : null
  // Derivat o singură dată, folosit de orice loc care presupunea „dacă
  // `project` e încărcat, sunt pe ecranul proiectului" — o presupunere
  // adevărată înainte de „Ale mele", unde o pasă docată încarcă proiectul EI
  // ca să meargă formularul, fără să schimbe ecranul. Un singur nume, ca FAB-ul
  // și scurtăturile de tastatură să nu poată diverge (au divergat o dată).
  const inInbox = screen === 'inbox'
  // „Ale mele" și un filtru: ecrane-listă transversale, fără proiect al lor.
  const offProject = inInbox || filterId !== null
  // Ecranele cu rânduri de sarcină (glisare, selecție de telefon).
  const taskList = smartList !== null || filterId !== null
  // Contor, nu boolean: fiecare apăsare pe „+" trebuie să refocuseze inputul,
  // chiar dacă lista era deja deschisă. Un boolean ar fi „true" a doua oară.
  const [focusQuickAdd, setFocusQuickAdd] = useState(0)
  // `a` / `C` din modul Vim în „7 zile": captura cade în ziua rândului de sub
  // cursor, nu pe mâine. Se uită la prima captură și la schimbarea ecranului.
  const [captureDue, setCaptureDue] = useState<string | null>(null)
  // Același prag ca bara de jos și FAB-ul: sub el, captura e foaia rapidă.
  const narrow = useNarrow()
  /**
   * Foaia rapidă, din FAB (sau din C pe telefon). `flushSync` + focus în
   * ACELAȘI handler: Android și iOS ridică tastatura doar la un focus dat
   * dintr-un gest al omului. Un focus din efect sau din `autoFocus` (care
   * rămâne doar ca plasă) vine după gest, iar foaia ar sta deschisă fără
   * tastatură.
   */
  const openQuick = (forced?: QuickCtx) => {
    const ctx: QuickCtx | null = forced ?? (smartList
      ? { mode: 'list', defaultDueAt: smartListDueAt(smartList) }
      : project ? { mode: 'project', projectId: project.id, wave: activeWave } : null)
    if (!ctx) return
    flushSync(() => pushSheet({ kind: 'quick-add', ctx }))
    document.querySelector<HTMLInputElement>('.quick-sheet .qa-input')?.focus()
  }
  /**
   * „+ Task” într-un proiect (buton, C, `a`): în „Listă”, pe laptop, rândul de
   * adăugare din listă — scrii și Enter, iar tichetul deschis rămâne deschis.
   * Celelalte vederi n-au o listă în care să scrii: acolo se deschide formularul.
   */
  const newIssue = () => {
    if (!project) return
    if (tab === 'list' && !narrow) { setFocusQuickAdd((n) => n + 1); return }
    if (leaveDocked()) openNewIssue()
  }
  const newIssueRef = useRef(newIssue)
  newIssueRef.current = newIssue
  const openQuickRef = useRef(openQuick)
  openQuickRef.current = openQuick
  // Editorul descrierii e un chunk separat (CodeMirror): se aduce după primul
  // cadru, ca să fie gata până deschizi primul tichet.
  useEffect(() => {
    const id = window.setTimeout(preloadEditor, 1500)
    return () => window.clearTimeout(id)
  }, [])
  // Widget-ul de pe ecranul de start (NativeBridge): foaia rapidă pe „Azi",
  // oricare ar fi ecranul de sub ea — ca bara de captură de pe Linux.
  useEffect(() => {
    const on = () => openQuickRef.current({ mode: 'list', defaultDueAt: smartListDueAt('today') })
    window.addEventListener('hz:widget-quick', on)
    return () => window.removeEventListener('hz:widget-quick', on)
  }, [])
  const [tab, setTab] = useState<Tab>(() => {
    const saved = viewStore.get('horizontal:last-tab')
    return saved === 'ordine' || saved === 'list' || saved === 'graf' || saved === 'teme' ? saved : 'list'
  })
  const [showInfo, setShowInfo] = useState(false)
  const [showSearch, setShowSearch] = useState(false)
  // „Mergi la…" (z, gp, :) — doar cu modul Vim; vezi `useKeyDispatcher` mai jos.
  const [showGoTo, setShowGoTo] = useState(false)
  // ─────────────────────────────────────────────────────────────────────────
  // Mașina de stări a URL-ului. Cine deține URL-ul, și când:
  //
  //   • un ticket deschis (`ticketId` din stiva de sheet-uri) → `/<id>`;
  //   • altfel proiectul selectat → `/project/<slug>`, sau `/` fără proiect.
  //
  // Formularul de tichet nou și cardurile de dependență din stivă NU dețin
  // URL-ul. Regula se aplică în patru efecte, în ordinea asta:
  //   1. boot (o singură dată, prin `bootDone`): citește path-ul → alege
  //      proiectul; un `/<id>` lasă `deepLinkPending` și așteaptă datele;
  //   2. proiect → URL: tace cât timp URL-ul aparține unui ticket;
  //   3. rezolvarea deep link-ului: deschide sheet-ul când sosesc issues
  //      (`issuesLoadedFor`) sau renunță onest dacă încărcarea a eșuat;
  //   4. `[ticketId]` sheet → URL: push la deschidere, back la închidere.
  // Plus handler-ul de `popstate`, singurul care merge invers: URL → stare.
  //
  // Refs, nu state, pentru că handler-ele de istoric citesc valorile *acum*,
  // în afara unui render. `historyDepth` (ținut și în `history.state`) spune
  // câte intrări am împins noi în sesiunea asta: 0 înseamnă că un
  // `history.back()` ar scoate userul din aplicație, deci rescriem în loc.
  // ─────────────────────────────────────────────────────────────────────────
  const urlSyncReady = useRef(false)
  const [notice, setNotice] = useState<string | null>(null)
  const clearNotice = useCallback(() => setNotice(null), [])
  // Setat cât timp un deep link se rezolvă, ca sincronizarea proiect → URL să
  // nu scrie /project/<slug> peste /MS-03. Vezi Task 4.
  const deepLinkPending = useRef<string | null>(null)
  // Cât are voie tichetul în așteptare să nu aștepte lista autoritară — vezi
  // `planOpen` (`src/lib/openEarly.ts`). Scris odată cu `deepLinkPending`.
  const pendingPlan = useRef<OpenPlan>('when-loaded')
  // Efectul de boot rulează o singură dată. `loading` e acum doar al pornirii —
  // `refresh()` nu-l mai ridică — dar garda rămâne: efectul depinde de `loading`
  // și n-are voie să se rejoace dacă altcineva îl atinge vreodată.
  const bootDone = useRef(false)
  // Stare, nu ref: randarea în care devine `true` e aceeași în care s-au
  // aplicat alegerile boot-ului (proiect, ecran) — vezi efectul „spre Azi".
  const [booted, setBooted] = useState(false)
  const sheetRef = useRef(sheet)
  sheetRef.current = sheet
  const ticketIdRef = useRef(ticketId)
  ticketIdRef.current = ticketId
  const tabRef = useRef(tab)
  tabRef.current = tab

  /**
   * Comutarea tabului de proiect. Închide foaia deschisă înainte de a comuta.
   *
   * Fără asta, un tichet deschis pe „Listă" sărea în față ca MODAL peste noul
   * tab: „Listă" și listele inteligente găzduiesc panoul lateral
   * (`registerSplitHost` din `SplitView`), „Cards", „Hartă" și „Teme" nu. La
   * comutare, `dockedIssueId` devine null cu stiva de foi încă plină, deci
   * `SheetHost` deschide modalul. Iar un formular docat arată ca o parte a
   * paginii, nu ca o foaie deschisă — de-aia tichetul părea că apare din
   * senin, iar odată apărut acoperea chiar bara de taburi.
   *
   * Redimensionarea ferestrei rămâne cum era, deliberat: acolo mutarea între
   * panou și modal e exact ce trebuie să se întâmple, fiindcă rămâi în aceeași
   * vizualizare și n-ai voie să pierzi ce ai scris. Comutarea tabului e o
   * navigare — formularul nu te urmează.
   *
   * Trăiește aici, nu în `ProjectDetail`, fiindcă are DOUĂ intrări: butoanele
   * de tab și tastele 1–4. Un formular docat nu e un modal, deci scurtăturile
   * nu sunt oprite de nimic altceva.
   *
   * Dacă garda de close refuză (modificări nesalvate), tabul NU se schimbă:
   * confirmarea ei se vede în formularul care e încă pe ecran.
   */
  /**
   * O foaie e MODALĂ doar dacă nu e docată în panoul lateral. Aceeași formulă
   * ca în `hooks.ts`, care o folosește pentru tastatura listei — panoul nu e un
   * modal, deci nu blochează tastele.
   */
  const modalOpen = sheet.kind !== 'none' && !dockedIssueId

  /**
   * Pleacă de la formularul docat, dacă e vreunul. Întoarce `false` dacă garda
   * de close a refuzat (modificări nesalvate) — atunci apelantul NU continuă.
   *
   * Trebuie chemată de orice acțiune care ÎNLOCUIEȘTE stiva de foi (C, O, P,
   * comutarea tabului). `openNewIssue()` face `setSheets([...])`, deci fără
   * asta un formular docat cu modificări nesalvate ar dispărea în tăcere — și
   * asta e exact ce `openEditIssue` se ferește să facă la un click în listă.
   */
  const leaveDocked = useCallback(() => {
    if (sheetRef.current.kind === 'none') return true
    return closeSheet()
  }, [closeSheet])

  const changeTab = useCallback((next: Tab) => {
    if (next === tabRef.current) return
    if (!leaveDocked()) return
    setTab(next)
  }, [leaveDocked])
  const projectRef = useRef(project)
  projectRef.current = project
  // Citit din `settleUrl`, care e chemat și din handlere de istoric — acolo un
  // `screen` închis peste clojură ar fi poza de la montare, nu ecranul de
  // acum. Full `screen`, nu `smartList`: „Ale mele" trebuie tratat la fel ca o
  // listă inteligentă aici — ambele forțează `/`, indiferent ce proiect s-a
  // încărcat între timp în store pentru formularul unei sarcini.
  const screenRef = useRef(screen)
  screenRef.current = screen
  const projectsRef = useRef(projects)
  projectsRef.current = projects
  const byIdRef = useRef(byId)
  byIdRef.current = byId
  const dueRef = useRef(dueIssues)
  dueRef.current = dueIssues

  // Adâncimea intrării curente în istoric, memorată în history.state. Intrarea
  // cu care s-a încărcat pagina nu are state → 0 → nu avem nimic al nostru în
  // spate, deci history.back() ar scoate userul din aplicație.
  const historyDepth = useRef<number>(readDepth())
  /**
   * Path-ul care era în bară când am împins intrarea ticketului curent — adică
   * unde ar ateriza un `history.back()` la închiderea foii. `null` înseamnă „nu
   * noi am împins-o" (deep link rece, sau o pagină reîncărcată peste un card
   * deschis): acolo nu se poate ști ce e în spate, deci nu navigăm.
   */
  const behindTicket = useRef<string | null>(null)
  /**
   * Ecranul pe care era omul când am împins intrarea ticketului. Cu tichetul
   * deschis în panou poți schimba ecranul (alt proiect din bara laterală), iar
   * URL-ul rămâne al ticketului — în spate stă tot ecranul vechi. Un `back()`
   * la închidere te-ar fi aruncat acolo (un clic pe „Cards" ducea pe „Azi").
   */
  const behindScreen = useRef<string | null>(null)
  // Pe o listă proiectul din store e doar al tichetului deschis, deci nu
  // contează; contează doar dacă ești pe un proiect ca ecran.
  const screenKey = () => screenRef.current ? `s:${screenRef.current}` : `p:${projectRef.current?.id ?? ''}`
  /** Un back ne-ar duce pe alt ticket sau pe alt ecran? Atunci rescriem URL-ul în loc să navigăm. */
  const backLandsOnTicket = () =>
    behindTicket.current === null || parseTicketPath(behindTicket.current) !== null
    || behindScreen.current !== screenKey()
  // O intrare pe `/` își poartă și ecranul (`hzScreen`), ca Back să știe pe
  // ce tab aterizează — vezi `TopScreen`.
  const entryState = (path: string) => (path === '/'
    ? { hzDepth: historyDepth.current, hzScreen: screenRef.current ?? (showUsersRef.current ? 'users' : 'today') }
    : { hzDepth: historyDepth.current })
  const pushPath = (path: string) => {
    historyDepth.current += 1
    appHistory.pushState(entryState(path), path)
  }
  const replacePath = (path: string) => {
    appHistory.replaceState(entryState(path), path)
  }
  const projectPath = (p: Project | null) => (p ? `/project/${slugify(p.name)}` : '/')
  /**
   * Așază URL-ul pe destinația reală (proiect sau landing), fără intrare nouă.
   *
   * Cu o listă inteligentă SAU „Ale mele" pe ecran, destinația reală e `/`
   * oricare ar fi proiectul primit: acolo proiectul e încărcat doar ca să
   * meargă formularul sarcinii, nu e ecranul pe care te afli. Fără regula
   * asta, închiderea sau ștergerea unei sarcini din „Azi" (sau dintr-o pasă
   * deschisă din „Ale mele") lăsa în bară `/project/<slug>` — iar următoarea
   * repornire chiar te muta acolo.
   */
  const settleUrl = (p: Project | null) => {
    const path = projectPath(screenRef.current ? null : p)
    if (appHistory.pathname !== path) replacePath(path)
  }
  /**
   * Un Back a fost refuzat (formular cu modificări nesalvate) → punem URL-ul
   * înapoi pe starea care rămâne pe ecran: ticketul deschis, altfel proiectul.
   * Idempotent: dacă intrarea pe care am aterizat arată deja starea corectă nu
   * împingem nimic, altfel ar rămâne o intrare duplicat pe care nimic nu o mai
   * scoate și următorul Back n-ar face nimic vizibil.
   */
  const reassertUrl = () => {
    const open = ticketIdRef.current
    // Cu o listă pe ecran, destinația e `/` (aceeași regulă ca `settleUrl`):
    // formularul deschis din „…" al foii rapide încarcă proiectul doar în store.
    const path = open ? ticketPath(open) : projectPath(screenRef.current ? null : projectRef.current)
    if (appHistory.pathname !== path) pushPath(path)
  }
  const mainRef = useRef<HTMLElement>(null)
  const [pullY, setPullY] = useState(0)
  const pullStart = useRef<{ x: number; y: number; axis: Axis } | null>(null)
  const pullYRef = useRef(0)
  const THRESHOLD = 72

  // Aceeași regulă de direcție ca glisarea rândurilor (`lockAxis` din
  // `lib/swipe`): un gest blocat pe orizontală e al rândului și nu poate
  // porni și reîmprospătarea, nici invers. Până la blocare, o tragere în jos
  // e doar reținută (`preventDefault`), nu încă numărată.
  useEffect(() => {
    const el = mainRef.current
    if (!el) return
    const onStart = (e: TouchEvent) => {
      if (el.scrollTop === 0) pullStart.current = { x: e.touches[0].clientX, y: e.touches[0].clientY, axis: 'pending' }
    }
    const onMove = (e: TouchEvent) => {
      const p = pullStart.current
      if (p === null) return
      const dx = e.touches[0].clientX - p.x
      const dy = e.touches[0].clientY - p.y
      if (p.axis === 'pending') {
        p.axis = lockAxis(dx, dy)
        if (p.axis === 'pending') { if (dy > 0 && e.cancelable) e.preventDefault(); return }
      }
      if (p.axis === 'h') { pullStart.current = null; return }
      if (dy > 0) {
        e.preventDefault()
        pullYRef.current = Math.min(dy, THRESHOLD * 1.5)
        setPullY(pullYRef.current)
      }
    }
    const onEnd = async () => {
      if (pullYRef.current >= THRESHOLD) await refresh()
      pullStart.current = null
      pullYRef.current = 0
      setPullY(0)
    }
    el.addEventListener('touchstart', onStart, { passive: true })
    el.addEventListener('touchmove', onMove, { passive: false })
    el.addEventListener('touchend', onEnd, { passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart)
      el.removeEventListener('touchmove', onMove)
      el.removeEventListener('touchend', onEnd)
    }
  }, [refresh])

  // Ce secțiune era deschisă la ultima folosire. Fără asta, un PWA deschis de pe
  // ecranul de start ar ateriza mereu în proiecte, nu în lista de azi (sau, cu
  // „Ale mele" restaurat, într-un proiect la întâmplare).
  useEffect(() => {
    if (screen) viewStore.set(LAST_VIEW_KEY, `smart:${screen}`)
    else if (project) viewStore.remove(LAST_VIEW_KEY)
  }, [screen, project])

  /**
   * Proiectul de sub o listă: al tichetului deschis, altfel niciunul. Un tichet
   * deschis (docat sau modal) PESTE o listă își are proiectul în store
   * (`openTaskAnywhere`); o comutare pe altă listă cu tichetul încă deschis
   * (bara laterală, Ctrl+G, „Azi" din notificare, panoul dublu) nu are voie
   * să-l descarce. Cu `selectProject(null)`, formularul docat rămânea pe „Se
   * încarcă tichetul…" la nesfârșit — `byId` e al proiectului selectat.
   */
  const listProject = (): string | null => {
    const t = ticketIdRef.current
    return t ? resolveTicketProject(projectsRef.current, t)?.id ?? null : null
  }
  const listProjectRef = useRef(listProject)
  listProjectRef.current = listProject

  const openScreen = useCallback((s: Screen) => {
    setShowUsers(false)
    setScreen(s)
    selectProject(listProjectRef.current())
  }, [selectProject])

  const exitSmartList = useCallback(() => {
    setScreen(null)
    viewStore.remove(LAST_VIEW_KEY)
    // Deschiderea unei sarcini încarcă proiectul ei în store, fără să schimbe
    // ecranul. Fără curățenia asta, un Back din „Azi" (sau dintr-o pasă
    // deschisă din „Ale mele") ar ateriza pe boardul ultimei sarcini deschise —
    // un loc pe care nu l-a cerut nimeni.
    selectProject(null)
  }, [selectProject])

  // Remember the active tab globally — persists across refreshes AND across
  // project switches. The chosen view stays until the user changes it.
  useEffect(() => { viewStore.set('horizontal:last-tab', tab) }, [tab])

  const findBySlug = (slug: string) => projects.find((p) => slugify(p.name) === slug)

  // Fallback: selectează ultimul proiect folosit (dacă există), din localStorage.
  // Întoarce proiectul pe care am aterizat, ca apelantul să poată așeza URL-ul.
  const selectLastUsedProject = (): Project | null => {
    const lastSlug = viewStore.get('horizontal:last-project')
    const found = lastSlug ? findBySlug(lastSlug) : null
    if (found) selectProject(found.id)
    return found ?? null
  }

  /**
   * Deschide ticketul cerut de URL. Dacă ticketul e în alt proiect, comută
   * proiectul și lasă efectul de rezolvare să deschidă sheet-ul după ce ajung
   * issues. Dacă nu există (prefix necunoscut sau ticket șters), anunță și
   * așază URL-ul pe destinația reală, ca să nu rămână agățat pe /XX-01.
   *
   * Se apelează din `popstate` (după ce stiva de sheet-uri a fost închisă, vezi
   * `onPop`) și din `openTaskAnywhere`, unde stiva e oricum goală — suntem
   * într-o listă inteligentă. În ambele cazuri precondiția e aceeași, deci
   * ramurile de eșec pot așeza URL-ul pe proiect fără să rămână un sheet de
   * ticket deschis sub un URL de proiect.
   */
  const resolveTicketUrl = (target: string) => {
    const current = projectRef.current
    const owner = resolveTicketProject(projectsRef.current, target)
    if (!owner) {
      setNotice(deepLinkNotice(target, 'missing'))
      settleUrl(current)
      return
    }
    if (current && owner.id === current.id) {
      if (byIdRef.current[target]) openIssue(target)
      else {
        setNotice(deepLinkNotice(target, 'missing'))
        settleUrl(current)
      }
      return
    }
    // Stiva e goală aici (vezi mai sus), deci foaia deschisă ar fi singura.
    const plan = planOpen({
      compact: narrowRef.current,
      docked: canDockRef.current,
      inList: listHas(target),
    })
    selectProject(owner.id)
    if (plan === 'now') {
      // Foaia de telefon citește sarcina din listă; proiectul vine în spate.
      openIssue(target)
      return
    }
    deepLinkPending.current = target
    pendingPlan.current = plan
  }
  const narrowRef = useRef(narrow)
  narrowRef.current = narrow
  const canDockRef = useRef(canDock)
  canDockRef.current = canDock
  const listsRef = useRef({ dueIssues, openIssues })
  listsRef.current = { dueIssues, openIssues }
  const listHas = (id: string) =>
    listsRef.current.dueIssues.some((i) => i.id === id) || listsRef.current.openIssues.some((i) => i.id === id)

  /**
   * Deschide o sarcină dintr-o listă inteligentă, PESTE listă.
   *
   * Sarcina poate aparține oricărui proiect, inclusiv unuia nedeschis
   * niciodată, iar formularul are nevoie de contextul acelui proiect: valurile,
   * temele, celelalte tichete pentru dependențe. `resolveTicketUrl` îl încarcă
   * (e același drum pe care merge un deep link) și deschide sheet-ul când sosesc
   * datele.
   *
   * Ce NU face, și aici era greșeala: nu părăsește lista. Prima versiune dădea
   * `setSmartList(null)`, deci se vedea o clipă boardul proiectului și abia apoi
   * apărea cardul — te muta din „Azi" într-un loc pe care nu-l cerusesi, iar la
   * închiderea cardului rămâneai acolo. Lista rămâne randată dedesubt fiindcă
   * `smartList` are prioritate față de `project` în randare; proiectul se
   * încarcă doar în store, ca formularul să funcționeze complet.
   */
  // Stabil: e `onOpen` pe fiecare rând memorat (`TaskRow`). O funcție nouă la
  // fiecare randare a lui App ar fi randat din nou toată lista la orice atingere.
  const resolveRef = useRef(resolveTicketUrl)
  resolveRef.current = resolveTicketUrl
  const openTaskAnywhere = useCallback((id: string) => resolveRef.current(id), [])

  // Step 1 — on load: read path, select project, then unlock URL sync.
  // Un path de ticket (/MS-03) nu conține proiectul, așa că îl deducem din
  // prefixul id-ului. Issues se încarcă lazy, deci sheet-ul se deschide mai
  // târziu, într-un efect separat, după ce ajung datele.
  useEffect(() => {
    if (loading || bootDone.current) return
    bootDone.current = true
    // Și un `/HZ-~…` e un path de tichet: o repornire offline peste foaia unei
    // sarcini nesincronizate o redeschide (sarcina trăiește în coadă, deci e în
    // `byId`). Dacă între timp a primit număr, `resolveIssueId` îl traduce.
    const target = parseTicketPath(appHistory.pathname, resolveIssueId)
    if (target) {
      // Un path de tichet spune CE e deschis, nu PE CE ecran. În aplicație, un
      // card dintr-o listă inteligentă se deschide PESTE listă (vezi
      // `openTaskAnywhere`), deci o repornire trebuie să se întoarcă tot acolo.
      // Fără asta se ateriza pe boardul proiectului, iar ștergerea ducea mai
      // departe, pe ultimul proiect folosit — te trezeai în două mutări într-un
      // loc pe care nu-l ceruseși. Și repornirea nu e ipotetică: `pwa.ts`
      // aplică un build nou la revenirea în tab, adică reîncarcă pagina exact
      // peste un card deschis.
      const lastView = parseLastView(viewStore.get(LAST_VIEW_KEY))
      if (lastView) setScreen(lastView)
      const owner = resolveTicketProject(projects, target)
      if (owner) {
        deepLinkPending.current = target
        // Fără `now`: la pornire listele pot fi încă goale, iar foaia de
        // telefon fără tichet ar spune „nu mai există".
        pendingPlan.current = planOpen({ compact: narrow, docked: false, inList: false })
        selectProject(owner.id)
      } else {
        // Fără proiecte în listă nu putem ști dacă ticketul a dispărut sau doar
        // listProjects() a eșuat — `error` face diferența.
        setNotice(deepLinkNotice(target, error ? 'load-failed' : 'missing'))
        // Cu o listă restaurată, ea E ecranul: un salt în ultimul proiect ar
        // muta userul de pe singurul loc pe care îl ceruse.
        if (lastView) settleUrl(null)
        else settleUrl(selectLastUsedProject())
      }
    } else {
      const match = appHistory.pathname.match(/^\/project\/(.+)$/)
      if (match) {
        const found = findBySlug(match[1])
        if (found) selectProject(found.id)
      } else {
        // Pornire proaspătă → „Azi", mereu: aplicația deschisă dimineața
        // răspunde la „ce am azi", nu la „unde am rămas acum trei zile".
        // Reîncărcarea aceleiași file e altă întrebare — acolo userul nu
        // pleca nicăieri, deci lista memorată bate ultimul proiect.
        let firstRun = true
        try {
          firstRun = sessionStorage.getItem(SESSION_KEY) === null
          sessionStorage.setItem(SESSION_KEY, '1')
        } catch {
          // Fereastră privată / stocare blocată: tratăm ca pornire proaspătă.
        }
        // Un panou al panoului dublu nu „pornește" niciodată: gazda i-a scris
        // ecranul (`seedPane`), iar o reîncărcare a filei îl reface de acolo.
        if (isPane()) firstRun = false
        const lastView = parseLastView(viewStore.get(LAST_VIEW_KEY))
        if (firstRun) setScreen('today')
        else if (lastView) setScreen(lastView)
        else selectLastUsedProject()
      }
    }
    urlSyncReady.current = true
    setBooted(true)
  }, [loading]) // eslint-disable-line react-hooks/exhaustive-deps

  // Abia după boot (`booted`): în randarea boot-ului clojura vede încă starea
  // dinainte de alegerile lui și ar fi trimis pe „Azi" un deep link de proiect.
  // Fără ecran și fără proiect nu mai e nimic de arătat: lista „Toate
  // proiectele" a dispărut (2026-10-15). Orice drum care ajungea acolo — un
  // proiect șters, un `/project/<slug>` necunoscut, o pornire fără proiecte,
  // Back pe o intrare veche — aterizează pe „Azi", rădăcina. O singură regulă,
  // aici, în loc de câte o ramură la fiecare drum.
  useEffect(() => {
    if (!booted || loading) return
    if (!screen && !project && !(showUsers && isAdmin)) {
      setShowUsers(false)
      setScreen('today')
    }
  }, [booted, loading, screen, project, showUsers, isAdmin])

  // Rezolvă deep link-ul în așteptare de îndată ce issues proiectului sunt
  // încărcate. Semnalul e `issuesLoadedFor` — o listă goală nu poate distinge
  // „încă nu s-a încărcat” de „proiect fără tichete”. `issuesLoadFailedFor` e
  // celălalt capăt: fără el, un eșec de încărcare ar lăsa `deepLinkPending`
  // agățat pe vecie, iar sincronizarea proiect → URL ar tăcea toată sesiunea.
  useEffect(() => {
    const pending = deepLinkPending.current
    if (!pending || !project) return
    // Deschiderea timpurie (`planOpen`): tichetul e deja în `byId` — din
    // memoria sesiunii sau din cadrul bazei locale —, deci foaia nu mai
    // așteaptă runda către server. Doar verdictul „nu există" o așteaptă.
    const early = pendingPlan.current !== 'when-loaded' && !!byId[resolveIssueId(pending)]
    if (!early && issuesLoadFailedFor === project.id) {
      deepLinkPending.current = null
      setNotice(deepLinkNotice(pending, 'load-failed'))
      settleUrl(project)
      return
    }
    if (!early && issuesLoadedFor !== project.id) return
    deepLinkPending.current = null
    // Încă o traducere: remaparea poate sosi cât se încărcau tichetele, iar
    // `byId` le are deja pe ID-ul real. Un ID provizoriu care nu e nici în
    // coadă, nici remapat (creare refuzată) cade pe ramura de mai jos, iar
    // URL-ul se așază pe ecran — nu rămâne pe un ID mort.
    const id = resolveIssueId(pending)
    if (byId[id]) openIssue(id)
    else {
      setNotice(deepLinkNotice(pending, 'missing'))
      settleUrl(project)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [issuesLoadedFor, issuesLoadFailedFor, project, byId, openIssue])

  // Step 2 — sync project → URL using name slug. Nu scrie nimic cât timp URL-ul
  // aparține unui ticket (deep link în curs de rezolvare, sau sheet deschis) —
  // altfel /project/<slug> ar călca peste /MS-03.
  useEffect(() => {
    if (!urlSyncReady.current) return
    const slug = project ? slugify(project.name) : null
    if (slug) viewStore.set('horizontal:last-project', slug)
    else viewStore.remove('horizontal:last-project')

    // URL-ul aparține unui ticket doar dacă un deep link se rezolvă sau un sheet
    // de ticket e deschis — nu doar pentru că pathname-ul *arată* ca un ticket.
    // Un deep link eșuat lasă /ZZ-99 în bară și trebuie suprascris.
    const ticketOwnsUrl = deepLinkPending.current !== null || ticketIdRef.current !== null
    if (ticketOwnsUrl) return
    // Un `goTop` își desface stiva cu `go(-n)`, asincron: până la `popstate`
    // bara e încă pe intrarea veche, iar un push aici s-ar înfige în mijloc.
    if (tabPop.current) return
    // Niciun ecran, niciun proiect: o stare de o randare, pe care efectul de
    // după boot o duce pe „Azi". Un push acum ar lăsa o intrare în plus.
    if (!screen && !project && !showUsers) return

    // Aceeași regulă ca `settleUrl`: cu o listă pe ecran, destinația e `/`.
    // Și `screen` în dependențe: un click în sidebar pe proiectul DEJA încărcat
    // sub listă (al sarcinii deschise din „Azi") schimbă doar ecranul, nu și
    // `project.id` — fără el URL-ul rămânea `/` peste boardul proiectului.
    const path = slug && !screen ? `/project/${slug}` : '/'
    if (appHistory.pathname !== path) pushPath(path)
    // Pe același `/` doar se schimbă ecranul (sidebar-ul nu trece prin
    // `goTop`): intrarea curentă își rescrie marcajul, ca un Back care se
    // întoarce aici să găsească ecranul de acum, nu pe cel de la împingere.
    // O intrare de foaie (`hzSheet`) nu se atinge — și-ar pierde marcajul.
    else if (path === '/' && !(appHistory.state as { hzSheet?: string } | null)?.hzSheet
      && readTopScreen() !== (screen ?? (showUsers ? 'users' : 'today'))) replacePath(path)
  }, [project?.id, screen, showUsers]) // eslint-disable-line react-hooks/exhaustive-deps

  // Sheet de ticket → URL. `ticketId` vine din stiva de sheet-uri, nu din vârf,
  // deci un card de dependență deschis peste formular nu atinge URL-ul.
  // Deschiderea în aplicație împinge o intrare, deci Back închide sheet-ul.
  useEffect(() => {
    if (!urlSyncReady.current) return
    // Tradus: bara pe `/HZ-~…` și foaia deschisă pe `HZ-13` (remapat) sunt
    // același tichet — doar se canonizează, fără intrare nouă.
    const onTicketUrl = parseTicketPath(appHistory.pathname, resolveIssueId)

    if (ticketId) {
      const path = ticketPath(ticketId)
      if (appHistory.pathname === path) return
      // URL-ul e deja al acestui ticket (alt caps, după un deep link) → doar îl
      // canonizăm, fără intrare nouă.
      if (onTicketUrl === ticketId) replacePath(path)
      else {
        // Ce era în bară înainte de intrarea asta. Vezi `behindTicket`.
        behindTicket.current = appHistory.pathname
        behindScreen.current = screenKey()
        pushPath(path)
      }
    } else if (onTicketUrl && deepLinkPending.current === null) {
      // `ticketId` e null, dar asta nu înseamnă întotdeauna „s-a închis tot".
      // Poate fi și „am înlocuit formularul unui ticket cu unul de ticket NOU",
      // care n-are id — deci nu deține URL-ul. Un `back()` aici ar declanșa
      // `popstate`, iar handlerul lui închide orice foaie deschisă: exact pe
      // cea abia deschisă. Așa murea „+ Tichet" (și tasta C) cu un tichet
      // docat pe ecran — formularul vechi se închidea, cel nou nu apărea.
      // Cu o foaie încă pe stivă rescriem URL-ul, fără să navigăm.
      if (sheetRef.current.kind !== 'none') settleUrl(projectRef.current)
      // Sheet-ul s-a închis dar URL-ul e încă de ticket. Garda `onTicketUrl`
      // previne un back dublu când popstate a fost cel care a închis sheet-ul.
      // `backLandsOnTicket()` e a doua gardă: un `back()` orb presupune că în
      // spate e ecranul pe care erai, dar acolo poate sta alt tichet — iar
      // `onPop` își face datoria și îl deschide. Ștergeai o sarcină din „Azi"
      // și îți sărea în panou un tichet din alt proiect.
      else if (historyDepth.current > 0 && !backLandsOnTicket()) appHistory.back()
      // Deep link rece: intrarea de ticket e prima din sesiune, un back ar
      // scoate userul din aplicație. Rescriem în loc să navigăm.
      else settleUrl(projectRef.current)
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [ticketId])

  /**
   * Foaia rapidă n-are URL, dar are intrare în istoric: Back (gestul de pe
   * Android) trebuie s-o închidă, nu să iasă din aplicație. Se împinge aceeași
   * cale, marcată `hzSheet`.
   *
   * Închisă pe altă cale (fundalul, Esc), intrarea se desface cu un `back()`
   * pe care `onPop` îl înghite (`quickPop`) — altfel ar rămâne în istoric o
   * intrare moartă, iar următorul Back n-ar face nimic vizibil. Trecută în
   * formularul complet („…"), intrarea se moștenește: `replaceState` scoate
   * doar marcajul, iar Back închide formularul.
   *
   * O reîncărcare cu marcajul în stare lasă un Back în gol (foaia nu se
   * redeschide). Acceptat: o singură apăsare, fără nimic stricat.
   */
  const quickEntry = useRef(false)
  const quickPop = useRef(false)
  useEffect(() => {
    if (!urlSyncReady.current) return
    const marked = (appHistory.state as { hzSheet?: string } | null)?.hzSheet === 'quick'
    if (sheet.kind === 'quick-add') {
      if (quickEntry.current) return
      quickEntry.current = true
      historyDepth.current += 1
      appHistory.pushState({ hzDepth: historyDepth.current, hzSheet: 'quick' }, appHistory.pathname)
      return
    }
    if (!quickEntry.current) return
    quickEntry.current = false
    if (!marked) return
    if (sheet.kind === 'none') { quickPop.current = true; appHistory.back() }
    else replacePath(appHistory.pathname)
  }, [sheet.kind]) // eslint-disable-line react-hooks/exhaustive-deps

  /**
   * Straturile acțiunilor pe sarcini (modul de selecție, foaia de dată/⋮) au
   * fiecare o intrare în istoric, ca foaia rapidă: Back pe Android iese din
   * selecție, nu din aplicație. Închise pe altă cale (o acțiune care iese
   * singură din selecție, săgeata din antet), intrările se desfac cu un singur
   * `go(-n)`, pe care `onPop` îl înghite (`layerPop`).
   */
  const layerEntries = useRef(0)
  const layerPop = useRef(false)
  useEffect(() => {
    const want = ta.layers
    const have = layerEntries.current
    if (want > have) {
      for (let i = have; i < want; i++) {
        historyDepth.current += 1
        appHistory.pushState({ hzDepth: historyDepth.current, hzSheet: 'layer' }, appHistory.pathname)
      }
      layerEntries.current = want
    } else if (want < have) {
      layerEntries.current = want
      layerPop.current = true
      appHistory.go(want - have)
    }
  }, [ta.layers])

  /**
   * Tab-urile de sus (bara de jos; rândurile din sertar) și istoricul lor.
   *
   * „Azi" e ecranul de start, deci rădăcina istoricului (adâncimea 0). Orice
   * alt tab stă într-o SINGURĂ intrare peste ea, pe `/`, marcată `hzScreen`.
   * De aici iese convenția Android pentru o bară de jos: Back de pe „7 zile"
   * sau „Ale mele" duce pe „Azi", iar de pe „Azi" iese din aplicație (nu mai
   * e nimic al nostru în spate). Un proiect din sertar stă tot peste „Azi"
   * (`goProject`), la fel „Utilizatori” (`users`, deschis din rotița de setări).
   *
   * Comutarea unui tab desface tot ce era deasupra rădăcinii (`go(-n)`) și
   * reclădește stiva canonică `[Azi]` sau `[Azi, tab]`. Altfel fiecare atingere
   * a barei ar fi adăugat o intrare și Back ar fi refăcut drumul tab cu tab.
   * `go` e asincron: între timp efectul proiect → URL tace (`tabPop`), iar
   * `onPop` termină treaba.
   *
   * Cu o foaie, o selecție sau foaia rapidă deschise, istoricul nu se atinge:
   * intrările lor au propria mașinărie, iar pe telefon bara nici nu se vede
   * atunci. Rămâne doar comutarea de stare, ca înainte.
   */
  const tabPop = useRef<TopScreen | { project: string } | null>(null)
  const applyTop = (t: TopScreen) => {
    setShowUsers(t === 'users')
    setScreen(t === 'users' ? null : t)
    selectProject(listProjectRef.current())
  }
  /** Așază stiva canonică de pe rădăcină: `[Azi]`, sau `[Azi, t]`. */
  const settleTop = (t: TopScreen) => {
    if (historyDepth.current !== 0) {
      appHistory.replaceState({ hzDepth: historyDepth.current, hzScreen: t }, '/')
      return
    }
    appHistory.replaceState({ hzDepth: 0, hzScreen: 'today' }, '/')
    if (t === 'today') return
    historyDepth.current = 1
    appHistory.pushState({ hzDepth: 1, hzScreen: t }, '/')
  }
  const goTop = (t: TopScreen) => {
    applyTop(t)
    if (sheetRef.current.kind !== 'none' || layerEntries.current > 0 || quickEntry.current) return
    if (historyDepth.current === 0) settleTop(t)
    else {
      tabPop.current = t
      appHistory.go(-historyDepth.current)
      // Plasă: dacă adâncimea ținută ar minți și `go` n-ar avea unde merge,
      // `popstate` nu vine — iar fără asta efectul proiect → URL ar tăcea
      // toată sesiunea. Atunci doar marcăm intrarea curentă.
      window.setTimeout(() => {
        if (tabPop.current !== t) return
        tabPop.current = null
        appHistory.replaceState({ hzDepth: historyDepth.current, hzScreen: t }, '/')
      }, 1000)
    }
  }

  /**
   * Un proiect deschis din sertar: stiva canonică `[Azi, proiect]`, ca la
   * `goTop` — Back din proiect duce pe „Azi", nu pe o listă de proiecte care
   * pe telefon nu mai e un tab. Același mecanism (`go(-n)` + `tabPop`), deci
   * și intrarea sertarului se desface odată cu restul.
   */
  const settleProject = (id: string) => {
    const path = projectPath(projectsRef.current.find((p) => p.id === id) ?? null)
    if (historyDepth.current !== 0) {
      appHistory.replaceState({ hzDepth: historyDepth.current }, path)
      return
    }
    appHistory.replaceState({ hzDepth: 0, hzScreen: 'today' }, '/')
    historyDepth.current = 1
    appHistory.pushState({ hzDepth: 1 }, path)
  }
  const goProject = (id: string) => {
    setShowUsers(false)
    setScreen(null)
    viewStore.remove(LAST_VIEW_KEY)
    selectProject(id)
    if (sheetRef.current.kind !== 'none' || layerEntries.current > 0 || quickEntry.current) return
    if (historyDepth.current === 0) settleProject(id)
    else {
      const t = { project: id }
      tabPop.current = t
      appHistory.go(-historyDepth.current)
      // Aceeași plasă ca în `goTop`.
      window.setTimeout(() => {
        if (tabPop.current !== t) return
        tabPop.current = null
        appHistory.replaceState({ hzDepth: historyDepth.current }, projectPath(projectsRef.current.find((p) => p.id === id) ?? null))
      }, 1000)
    }
  }

  /**
   * Sertarul (☰, telefon). Ca foaia rapidă: n-are URL, dar are intrare în
   * istoric (`hzSheet: 'drawer'`), ca Back să-l închidă în loc să iasă din
   * aplicație. Închis pe fundal (sau ca să lase loc rotiței), intrarea se
   * desface cu un `back()` pe care `onPop` îl înghite (`drawerPop`). Alegerea
   * unui rând nu desface intrarea separat: `goTop`/`goProject` desfac oricum
   * tot ce e peste rădăcină, deci un Back după navigare nu redeschide sertarul.
   */
  const [drawer, setDrawer] = useState(false)
  const drawerEntry = useRef(false)
  const drawerPop = useRef(false)
  const openDrawer = () => {
    if (drawerEntry.current) return
    setDrawer(true)
    drawerEntry.current = true
    historyDepth.current += 1
    appHistory.pushState({ hzDepth: historyDepth.current, hzSheet: 'drawer' }, appHistory.pathname)
  }
  const closeDrawer = () => {
    setDrawer(false)
    if (!drawerEntry.current) return
    drawerEntry.current = false
    if ((appHistory.state as { hzSheet?: string } | null)?.hzSheet === 'drawer') {
      drawerPop.current = true
      appHistory.back()
    }
  }
  const pickFromDrawer = (t: NavTarget) => {
    setDrawer(false)
    drawerEntry.current = false
    if (t.kind === 'project') goProject(t.id)
    else if (t.kind === 'filter') goTop(filterScreen(t.id))
    else goTop(t.screen)
  }
  const openDrawerRef = useRef(openDrawer)
  openDrawerRef.current = openDrawer
  const closeDrawerRef = useRef(closeDrawer)
  closeDrawerRef.current = closeDrawer
  // Lărgită peste prag, fereastra n-are sertar (are sidebar).
  useEffect(() => { if (!narrow && drawerEntry.current) closeDrawerRef.current() }, [narrow])
  const canEdgeOpen = () => sheetRef.current.kind === 'none' && !drawerEntry.current && layerEntries.current === 0 && !quickEntry.current
  const canEdgeOpenRef = useRef(canEdgeOpen)
  canEdgeOpenRef.current = canEdgeOpen
  // Tragerea din marginea stângă. Direcția o decide `lockAxis`, ca la rânduri
  // și la tragerea de refresh; zona e exact cea pe care rândurile o lasă în
  // pace (`inEdge`), deci cele două gesturi nu pot porni din același deget.
  useEffect(() => {
    if (!narrow) return
    let s: { x: number; y: number; axis: Axis } | null = null
    const onStart = (e: TouchEvent) => {
      const t = e.touches[0]
      // Banda de valuri derulează orizontal și începe la marginea paginii:
      // o tragere spre dreapta pe ea e derulare înapoi, nu sertarul.
      const onBand = (e.target as Element | null)?.closest?.('header .tabs, .md-table-wrap')
      s = t.clientX < EDGE_PX && !onBand && canEdgeOpenRef.current() ? { x: t.clientX, y: t.clientY, axis: 'pending' } : null
    }
    const onMove = (e: TouchEvent) => {
      if (!s) return
      const dx = e.touches[0].clientX - s.x
      const dy = e.touches[0].clientY - s.y
      if (s.axis === 'pending') s.axis = lockAxis(dx, dy)
      if (s.axis === 'v') { s = null; return }
      if (drawerSwipe(s.x, s.axis, dx)) { s = null; openDrawerRef.current() }
    }
    const onEnd = () => { s = null }
    document.addEventListener('touchstart', onStart, { passive: true })
    document.addEventListener('touchmove', onMove, { passive: true })
    document.addEventListener('touchend', onEnd, { passive: true })
    document.addEventListener('touchcancel', onEnd, { passive: true })
    return () => {
      document.removeEventListener('touchstart', onStart)
      document.removeEventListener('touchmove', onMove)
      document.removeEventListener('touchend', onEnd)
      document.removeEventListener('touchcancel', onEnd)
    }
  }, [narrow])

  // Editorul de filtru (în `SheetHost`) nu știe de navigare: după salvare cere
  // Shell-ului ecranul filtrului, iar după ștergere pleacă de pe el, pe „Azi".
  const goTopRef = useRef(goTop)
  goTopRef.current = goTop
  const goProjectRef = useRef(goProject)
  goProjectRef.current = goProject
  useEffect(() => {
    // După randare, nu acum: editorul tocmai a cerut `closeSheet()`, iar cu
    // foaia încă în `sheetRef` `goTop` ar sări peste istoric și ar rescrie
    // rădăcina („Azi") cu filtrul — Back ar fi ieșit din aplicație.
    const later = (f: () => void) => window.setTimeout(f, 0)
    const onOpen = (e: Event) => {
      const id = (e as CustomEvent<string>).detail
      if (!id) return
      later(() => {
        if (narrow) goTopRef.current(filterScreen(id))
        else { setShowUsers(false); setScreen(filterScreen(id)); selectProject(listProjectRef.current()) }
      })
    }
    const onDeleted = (e: Event) => {
      if (screenRef.current !== filterScreen((e as CustomEvent<string>).detail)) return
      later(() => {
        if (narrow) goTopRef.current('today')
        else setScreen('today')
      })
    }
    // „Utilizatori” din rotița de setări: același tipar, foaia abia s-a închis.
    const onUsers = () => later(() => {
      if (narrow) goTopRef.current('users')
      else { setShowUsers(true); setScreen(null); selectProject(listProjectRef.current()) }
    })
    // Atingerea pe notificarea fixă din bară (Android, `NativeBridge`): „Azi".
    const onToday = () => later(() => {
      if (narrow) goTopRef.current('today')
      else { setShowUsers(false); setScreen('today'); selectProject(listProjectRef.current()) }
    })
    window.addEventListener(GO_TODAY_EVENT, onToday)
    window.addEventListener(OPEN_FILTER_EVENT, onOpen)
    window.addEventListener(FILTER_DELETED_EVENT, onDeleted)
    window.addEventListener(OPEN_USERS_EVENT, onUsers)
    return () => {
      window.removeEventListener(GO_TODAY_EVENT, onToday)
      window.removeEventListener(OPEN_FILTER_EVENT, onOpen)
      window.removeEventListener(FILTER_DELETED_EVENT, onDeleted)
      window.removeEventListener(OPEN_USERS_EVENT, onUsers)
    }
  }, [narrow, selectProject])

  // Browser back/forward → sync store. Un path de ticket nu schimbă proiectul;
  // doar deschide sau închide sheet-ul.
  useEffect(() => {
    const onPop = () => {
      historyDepth.current = readDepth()
      // Desfacerea cerută de `goTop`: suntem pe rădăcină, starea e deja pusă.
      if (tabPop.current) {
        const t = tabPop.current
        tabPop.current = null
        if (typeof t === 'string') settleTop(t)
        else settleProject(t.project)
        return
      }
      // Desfacerea intrării sertarului, cerută de noi (fundal, rotiță).
      if (drawerPop.current) { drawerPop.current = false; return }
      // Back peste sertar îl închide și atât.
      if (drawerEntry.current) { drawerEntry.current = false; setDrawer(false); return }
      // Desfacerea intrării foii rapide, cerută chiar de noi (vezi efectul de
      // mai jos): foaia e deja închisă, iar URL-ul e același.
      if (quickPop.current) { quickPop.current = false; return }
      if (layerPop.current) { layerPop.current = false; return }
      // Back peste selecție sau peste o foaie de acțiuni: închide stratul de
      // sus și atât — ecranul rămâne același.
      if (layerEntries.current > 0) {
        layerEntries.current -= 1
        taRef.current.popLayer()
        return
      }
      // Back peste foaia rapidă o închide și atât. Fără `return`, pe `/` cu o
      // listă deschisă s-ar ajunge la `selectProject(null)` de mai jos.
      if (sheetRef.current.kind === 'quick-add') {
        quickEntry.current = false
        closeSheet()
        return
      }
      const target = parseTicketPath(appHistory.pathname, resolveIssueId)
      // Ticketul cerut e deja cel deschis (ex. un card de dependență peste el)
      // → nu resetăm stiva și nu deranjăm garda de close.
      if (target && ticketIdRef.current === target) return
      // Orice altă destinație închide stiva, inclusiv un alt ticket: un
      // formular cu modificări nesalvate nu are voie să dispară în silență.
      // Dacă garda blochează, nu mai navigăm nicăieri și punem URL-ul înapoi.
      if (sheetRef.current.kind !== 'none' && !closeSheet()) {
        reassertUrl()
        return
      }
      if (target) {
        // `closeSheet()` a golit stiva, iar `openIssue()` de mai jos o rescrie
        // în același handler → React 18 le grupează într-un singur render, deci
        // efectul `[ticketId]` nu vede niciodată starea intermediară „niciun
        // ticket deschis, dar URL de ticket” (care ar declanșa un back).
        resolveTicketUrl(target)
        return
      }
      // Pe `/`, intrarea spune ce tab arată (vezi `goTop`). Fără marcaj (o
      // intrare dinainte de el) rămâne vechiul comportament: doar iese din proiect.
      const top = appHistory.pathname === '/' ? readTopScreen() : null
      if (top) { applyTop(top); return }
      const match = appHistory.pathname.match(/^\/project\/(.+)$/)
      const found = match ? findBySlug(match[1]) : null
      if (found) setScreen(null)
      selectProject(found?.id ?? null)
    }
    return appHistory.onPop(onPop)
  }, [selectProject, projects, openIssue, closeSheet]) // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      // Panoul de referință se deschide de ORIUNDE, inclusiv din mijlocul unui
      // câmp de text sau peste un card deschis: e o combinație cu modificator,
      // deci nu poate fi confundată cu tastarea. De asta stă înaintea gărzilor
      // de mai jos, care există pentru tastele simple.
      if ((e.ctrlKey || e.metaKey) && e.key === ',') {
        e.preventDefault()
        setShowInfo((v) => !v)
        return
      }
      // Escape e tratat DE PANOU, în faza de captură — vezi InfoPanel. Aici ar
      // fi doar pe jumătate: un `return` nu oprește ascultătorul cardului, care
      // s-ar închide și el.

      const target = e.target as HTMLElement
      // Căutarea de tichete e Ctrl+K (ascultătorul de captură de mai jos);
      // Ctrl+F e iar căutarea din pagină a browserului, peste tot.
      if (['INPUT', 'TEXTAREA'].includes(target.tagName) || target.isContentEditable) return
      if (e.metaKey || e.ctrlKey || e.altKey) return

      if (e.key === 'Escape' && showSearch) { setShowSearch(false); return }
      // Gating pe MODAL, nu pe „există o foaie pe stivă". Panoul lateral nu e
      // un modal — `ui.tsx` o spune explicit, iar gating-ul listei din
      // `hooks.ts` o respectă deja (`modalOpen`, nu `sheet.kind`). Aici era
      // singurul loc rămas pe vechea gardă, deci cu un tichet deschis în panou
      // tasta C nu făcea NIMIC: nu puteai adăuga un tichet fără să închizi mai
      // întâi ce citeai.
      if (modalOpen) return
      if (showSearch) return
      if (showUsers) return

      // C (ca Ctrl+K, mai jos) înlocuiește stiva de foi, deci trece prin `leaveDocked()`:
      // altfel un formular docat cu modificări nesalvate ar dispărea în
      // tăcere, exact ce previne `openEditIssue` la un click în listă.
      // C = „creează", dar „creează" înseamnă altceva în cele două contexte.
      // Într-o listă inteligentă nu există proiect activ (se alege abia când
      // deschizi o sarcină), deci vechiul `project && openNewIssue()` nu făcea
      // NIMIC pe „Azi"/„7 zile". Acolo creare = quick add, cu selectorul lui de
      // proiect — fără Inbox, fiecare sarcină are un proiect. `canWrite` e
      // despre proiectul DESCHIS, deci nu se aplică; dreptul îl decide
      // `useWritableProjects`, care hrănește chiar selectorul acela.
      // `inInbox` taie fiecare ramură de mai jos care ar acționa pe `project`:
      // pe „Ale mele", o pasă docată încarcă proiectul EI în store ca formularul
      // să funcționeze, dar nu suntem pe ecranul acelui proiect. Fără gardă, C
      // deschidea un tichet nou ÎN PROIECTUL STRĂIN peste panou, iar 1-4
      // schimbau un tab de proiect care nici
      // nu se vede — exact scurgerea reparată la FAB, acum în ambele locuri.
      // Cu modul Vim, crearea e `a` (ca în yazi); în liste o ia dispecerul,
      // aici ajunge doar unde n-are gazdă de cursor (Cards, Hartă).
      if (vimOn ? e.key === 'a' : (e.key === 'c' || e.key === 'C')) {
        e.preventDefault()
        if (offProject) return
        if (smartList) {
          if (!writableProjects.length) return
          // Pe telefon rândul de captură nu există — foaia ține locul lui.
          if (narrow) openQuick()
          else setFocusQuickAdd((n) => n + 1)
          return
        }
        if (!canWrite) return
        newIssueRef.current()
      }
      // Fără scurtătură pentru proiect nou (decizia omului, 2026-10-17): un
      // proiect se creează doar din buton — prea rar ca să merite o tastă.
      else if (e.key === '?') { e.preventDefault(); setShowInfo(v => !v) }
      // Cu modul Vim, `[` e valul anterior (dispecerul), bara laterală e `gs`.
      else if (e.key === '[' && !vimOn) { e.preventDefault(); toggleSidebar() }
      else if (!offProject && e.key === '1' && project) { e.preventDefault(); changeTab('list') }
      else if (!offProject && e.key === '2' && project) { e.preventDefault(); changeTab('ordine') }
      else if (!offProject && e.key === '3' && project) { e.preventDefault(); changeTab('graf') }
      else if (!offProject && e.key === '4' && project) { e.preventDefault(); changeTab('teme') }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [project, openNewIssue, openNewProject, modalOpen, showInfo, showSearch, showUsers, canWrite, isAdmin, toggleSidebar, changeTab, leaveDocked, smartList, writableProjects, offProject, narrow, activeWave, vimOn]) // eslint-disable-line react-hooks/exhaustive-deps

  // Ctrl+K (⌘K) = căutarea de tichete, ca în Slack (decizia omului,
  // 2026-11-06; înainte O și Ctrl+F). De oriunde, și dintr-un câmp sau din
  // editorul de descriere: e o combinație, nu poate fi confundată cu tastarea.
  // În faza de CAPTURĂ și cu `preventDefault`, înaintea browserului — Chrome
  // și Firefox mută altfel focusul în bara de adrese. Două excepții:
  // „Mergi la…" are Ctrl+K ca săgeată în sus (Ctrl+J / Ctrl+K, ca în fzf), iar
  // peste un modal sau „Utilizatori" combinația doar se înghite, ca O și
  // Ctrl+F înainte: căutarea ar înlocui foaia de dedesubt.
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (!isSearchShortcut(e)) return
      if ((e.target as Element | null)?.closest?.('.goto-card')) return
      e.preventDefault()
      if (showSearch || modalOpen || showUsers) return
      if (leaveDocked()) setShowSearch(true)
    }
    window.addEventListener('keydown', onKey, true)
    return () => window.removeEventListener('keydown', onKey, true)
  }, [showSearch, modalOpen, showUsers, leaveDocked])

  // ── Modul Vim: un singur dispecer de taste (`src/vim.tsx`) ───────────────
  // Ce știe doar Shell-ul îi dă prin funcții citite LA APĂSARE, nu la montare.
  const vim = useVim()
  const resetVimLocal = useKeyDispatcher({
    blocked: () => modalOpen || showSearch || showInfo || showGoTo || drawerEntry.current,
    digitTabs: () => !offProject && !smartList && !!project && !showUsers,
    goTop: (t) => goTopRef.current(t),
    openGoTo: () => setShowGoTo(true),
    openSearch: () => { if (leaveDocked()) setShowSearch(true) },
    toggleHelp: () => setShowInfo((v) => !v),
    toggleSidebar,
    sidebarCollapsed: () => sidebarCollapsed,
    // Foaia setărilor înlocuiește stiva: un tichet docat cu modificări trece prin gardă.
    openSettings: () => { if (leaveDocked()) openAppSettings() },
    // `u`: exact ce ar face „ANULEAZĂ" din toastul de pe ecran.
    undo: () => {
      if (undoEntry) { takeUndo(); return true }
      if (recurrenceUndo) { void undoRecurrence(); return true }
      return false
    },
    newTask: (near) => {
      if (offProject) { showToast('Aici nu se creează: un filtru și „Ale mele" n-au o zi sau un proiect'); return }
      if (smartList) {
        if (!writableProjects.length) return
        // În „7 zile", ziua rândului de sub cursor; în „Azi" (și din restanțe) azi.
        const day = smartList === 'week' && near?.dueAt && dayOffset(near.dueAt, new Date()) >= 1
          ? startOfLocalDay(new Date(near.dueAt)).toISOString()
          : null
        if (narrow) openQuick({ mode: 'list', defaultDueAt: day ?? smartListDueAt(smartList) })
        else { setCaptureDue(day); setFocusQuickAdd((n) => n + 1) }
        return
      }
      // Într-un proiect: formularul de tichet nou, în valul activ (ca C).
      if (canWrite) newIssueRef.current()
    },
  })
  // Alt ecran, alt proiect, alt tab, alt val: cursorul și selecția de dinainte nu mai înseamnă nimic.
  useEffect(() => { vim.setCursor(null); resetVimLocal(); setCaptureDue(null) }, [vim, screen, project?.id, tab, activeWave, showUsers]) // eslint-disable-line react-hooks/exhaustive-deps
  const goTo = (t: GoTarget) => {
    if (t.kind === 'top') goTopRef.current(t.screen)
    else if (t.kind === 'filter') goTopRef.current(filterScreen(t.id))
    else if (t.kind === 'project') goProjectRef.current(t.id)
    else setActiveWave(t.number)
  }

  // Un drop care aterizează în afara zonei de fișiere lovește comportamentul
  // implicit al browserului și scoate utilizatorul din SPA — deschide fișierul
  // ca pagină, pierzând starea nesalvată. O pereche inertă la nivel de document
  // face ratarea fără efect. Înregistrată o singură dată, aici, nu în fiecare
  // componentă care acceptă fișiere.
  useEffect(() => {
    const swallow = (e: DragEvent) => {
      if (e.dataTransfer?.types.includes('Files')) e.preventDefault()
    }
    document.addEventListener('dragover', swallow)
    document.addEventListener('drop', swallow)
    return () => {
      document.removeEventListener('dragover', swallow)
      document.removeEventListener('drop', swallow)
    }
  }, [])

  // ── Panoul dublu: partea de PANOU (spec 2026-10-22-split-pane). Într-un
  // panou bara laterală e a gazdei; ce se apasă acolo ajunge aici ca `nav` și
  // trece pe aceleași drumuri ca un clic în bara proprie.
  const paneMode = isPane()
  const { savedFilters: paneFilters } = useHorizontal()
  const paneRoute: PaneRoute = {
    screen: showUsers ? 'users' : screen,
    projectId: project?.id ?? null,
    ticketId,
    path: appHistory.pathname,
    state: appHistory.state,
    // Cu un tichet deschis firimitura e a TICHETULUI (proiectul lui / ID-ul),
    // ca în machetă; altfel a ecranului.
    label: ticketId ? project?.name ?? ''
      : showUsers ? 'Utilizatori'
      : screen === 'today' ? 'Azi' : screen === 'week' ? '7 zile' : screen === 'inbox' ? 'Ale mele'
      : filterId ? paneFilters.find((f) => f.id === filterId)?.name ?? 'Filtru'
      : project?.name ?? '',
    accent: (ticketId || !screen) && !showUsers ? project?.accent ?? null : null,
  }
  const paneNav = (a: NavAction) => {
    if (a.type === 'screen') {
      if (isScreen(a.screen)) openScreen(a.screen)
    } else if (a.type === 'project') { setShowUsers(false); exitSmartList(); selectProject(a.id) }
    else if (a.type === 'filter-form') { if (leaveDocked()) openFilterForm(a.id) }
    else if (a.type === 'search') { if (leaveDocked()) setShowSearch(true) }
    else if (a.type === 'new-issue') openNewIssue()
    else if (a.type === 'new-project') openNewProject()
    else if (a.type === 'settings') openAppSettings()
  }
  // Garda de închidere a panoului e garda de închidere a foii: un formular cu
  // modificări nesalvate cere confirmarea de azi (și refuză până atunci).
  const paneTryClose = () => sheet.kind === 'none' || closeSheet() !== false
  const panePeer = usePaneLink(paneMode, paneRoute, paneNav, paneTryClose)
  useEffect(() => { setHostSidebarCollapsed(panePeer.sidebarCollapsed) }, [panePeer.sidebarCollapsed])
  // Rămas singur după ✕: un panou n-are antetul tichetului, panoul lateral și
  // nici ✕, deci ca „aplicație” era o fundătură (2026-11-06: omul a trebuit să
  // închidă aplicația). Imediat ce n-are nimic nesalvat, gazda se reîncarcă în
  // aplicația normală, din ruta lui. Cu un formular murdar așteaptă salvarea —
  // garda de ✕ (decizia din 2026-10-22) rămâne: nimic nesalvat nu se pierde.
  const [paneDockedDirty, setPaneDockedDirty] = useState(false)
  useEffect(() => (paneMode ? subscribeDockedDirty(setPaneDockedDirty) : undefined), [paneMode, subscribeDockedDirty])
  const paneClean = sheet.kind === 'none' || (dockedIssueId !== null && !paneDockedDirty)
  useEffect(() => {
    if (!paneMode || panePeer.split || !paneClean) return
    // Rândul de captură nu e o foaie, deci nu are gardă: un rând scris și
    // netrimis ține și el panoul pe loc (verificat pe secundă, până se golește).
    const ready = () => !isDockedDirty()
      && !Array.from(document.querySelectorAll<HTMLInputElement>('.qa-input')).some((i) => i.value.trim() !== '')
    if (ready()) { postPaneAdopt(); return }
    const t = setInterval(() => { if (ready()) { clearInterval(t); postPaneAdopt() } }, 1000)
    return () => clearInterval(t)
  }, [paneMode, panePeer.split, paneClean, isDockedDirty])

  // ── Panoul dublu: pornirea (documentul de sus, de la 1200px). Stânga =
  // unde erai, cu tichetul; dreapta = același ecran, fără tichet.
  const splitWide = useMediaQuery(SPLIT_MIN_QUERY)
  const canSplit = !paneMode && splitWide && !!onSplit
  const [openNewWindow] = useState(newWindowOpener)
  const startSplit = () => {
    if (!canSplit) return
    // Tichetul trece într-un alt formular (al panoului) — o remontare, ca la
    // „Deschide mare": cu modificări nesalvate refuză și clipește săgeata.
    if (dockedIssueId && isDockedDirty()) { nudgeSave(); return }
    if (sheet.kind !== 'none' && !dockedIssueId && closeSheet() === false) return
    const here = { screen: showUsers ? 'users' : screen, projectSlug: project ? slugify(project.name) : null, ticketId }
    seedPane('L', seedFor(here, true))
    seedPane('R', seedFor(here, false))
    const st: SplitState = { panes: ['L', 'R'], focus: 'L' }
    saveSplit(st)
    onSplit?.(st)
  }
  const startSplitRef = useRef(startSplit)
  startSplitRef.current = startSplit
  useEffect(() => {
    const on = () => startSplitRef.current()
    window.addEventListener(OPEN_SPLIT_EVENT, on)
    return () => window.removeEventListener(OPEN_SPLIT_EVENT, on)
  }, [])

  // Rândul marcat în sertar: ecranul de acum.
  const drawerCurrent: NavTarget | null = screen === 'today' || screen === 'week' || screen === 'inbox'
    ? { kind: 'screen', screen }
    : filterId ? { kind: 'filter', id: filterId }
    : !screen && project && !showUsers ? { kind: 'project', id: project.id } : null

  return (
    <div id="app" className={sidebarCollapsed ? 'sidebar-collapsed' : undefined}>
      {!paneMode && <Sidebar
        showUsers={showUsers && isAdmin}
        onNavigate={() => { setShowUsers(false); exitSmartList() }}
        smartList={smartList}
        onSmartList={openScreen}
        inboxActive={inInbox}
        inboxUnread={inbox.fresh.length}
        inboxTotal={inbox.fresh.length + inbox.rest.length}
        onInbox={() => openScreen('inbox')}
        filterId={filterId}
        onFilter={(id) => openScreen(filterScreen(id))}
        onFilterForm={(id) => { if (leaveDocked()) openFilterForm(id) }}
        onSearch={() => { if (leaveDocked()) setShowSearch(true) }}
        onSplit={canSplit ? startSplit : undefined}
        onNewWindow={!paneMode && !narrow ? openNewWindow ?? undefined : undefined}
        onRefresh={refresh}
        onInfo={() => setShowInfo(true)}
      />}
      <div className="app-body">
        {paneMode && <PaneBar route={paneRoute} peer={panePeer} onBack={() => closeSheet()} onClose={() => { if (paneTryClose()) postPaneClose() }} />}
        {ta.selectMode && ta.narrow && taskList ? <SelectionHeader /> : <Header onNewIssue={newIssue} onNewTask={() => { if (writableProjects.length) setFocusQuickAdd((n) => n + 1) }} onSearch={() => {
          // Focus în gestul atingerii, ca la foaia rapidă: altfel telefonul nu ridică tastatura.
          if (!leaveDocked()) return
          flushSync(() => setShowSearch(true))
          document.querySelector<HTMLInputElement>('.qs-input')?.focus()
        }} onRefresh={refresh} onInfo={() => setShowInfo(true)} canWrite={canWrite} smartList={smartList} onDrawer={openDrawer} sidebarCollapsed={sidebarCollapsed} onToggleSidebar={toggleSidebar} inbox={inInbox} filterId={filterId} />}
        <main ref={mainRef}>
          {pullY > 0 && (
            <div style={{ textAlign: 'center', padding: '6px 0', fontSize: 'calc(13px * var(--text-scale))', color: 'var(--txt-dim)', transform: `translateY(${pullY * 0.4}px)`, transition: pullY === 0 ? 'transform 0.3s' : 'none' }}>
              {pullY >= THRESHOLD ? '↑ Eliberează' : '↓ Trage pentru refresh'}
            </div>
          )}
          {error && <div className="banner">⚠ {error}</div>}
          {loading ? (
            <div className="view">
              <p className="empty">Se încarcă…</p>
            </div>
          ) : inInbox ? (
            <InboxView onOpen={openTaskAnywhere} />
          ) : filterId ? (
            <FilterView filterId={filterId} onOpenTask={openTaskAnywhere} />
          ) : smartList ? (
            <SmartListView kind={smartList} onOpenTask={openTaskAnywhere} focusSignal={focusQuickAdd} captureDueAt={captureDue} onCaptured={() => setCaptureDue(null)} />
          ) : showUsers && isAdmin ? (
            <UsersView />
          ) : project ? (
            <ProjectDetail tab={tab} setTab={changeTab} focusSignal={focusQuickAdd} />
          ) : (
            // O singură randare: efectul de mai sus o duce pe „Azi".
            <div className="view" />
          )}
        </main>
        {/* „Ale mele" n-are FAB: nu există „sarcină nouă" fără o zi și, cu
            proiectul curent gol pe acest ecran, condiția de mai jos ar fi
            arătat „Adaugă proiect" unui admin — un buton fără sens aici. */}
        {!offProject && !(ta.selectMode && ta.narrow) && (smartList || (project ? canWrite : isAdmin)) && (
          <button
            className="fab"
            aria-label={smartList ? 'Task nou' : project ? 'Adaugă tichet' : 'Adaugă proiect'}
            // FAB-ul se vede doar sub 900px, deci e mereu captura de telefon:
            // foaia rapidă, și într-o listă, și într-un proiect.
            onClick={smartList || project ? () => openQuick() : openNewProject}
          >
            <Icon name="add" size={24} />
          </button>
        )}
        {ta.selectMode && ta.narrow && taskList ? <SelectionBar /> : (
          <TabBar screen={screen} onScreen={goTop} />
        )}
      </div>
      {drawer && narrow && !paneMode && (
        <Drawer
          current={drawerCurrent}
          onPick={pickFromDrawer}
          onClose={closeDrawer}
          onSettings={() => { closeDrawer(); openAppSettings() }}
          onInfo={() => { closeDrawer(); setShowInfo(true) }}
          onNewProject={() => { closeDrawer(); openNewProject() }}
          onFilterForm={(id) => { closeDrawer(); openFilterForm(id) }}
        />
      )}
      {/* Două surse pentru un singur toast. `recurrenceUndo` are prioritate:
          e legat de o atingere chiar acum (bifarea) și e ACȚIONABIL — un
          `notice` pierdut sub el e doar informativ (deep link lipsă/eșuat),
          pe când un `recurrenceUndo` pierdut sub un `notice` ar fi o fereastră
          de anulare care nu apare deloc. În practică nu se ciocnesc: `notice`
          se scrie doar din efectele de boot/deep-link, `recurrenceUndo` doar
          dintr-o bifă explicită după ce aplicația e deja pornită. */}
      {/* Și o a treia, `undoEntry` (glisarea, bara de selecție): cea mai
          nouă dintre cele două anulări — store-ul le ține reciproc exclusive.
          Cheia pe `seq` repornește cronometrul la fiecare acțiune nouă, chiar
          cu același text („Mutat pe mâine" de două ori la rând). */}
      <Toast
        key={undoEntry ? `u${undoEntry.seq}` : 't'}
        message={undoEntry ? undoEntry.label : recurrenceUndo ? recurrenceUndo.label : notice ?? toast}
        onDone={undoEntry ? expireUndo : recurrenceUndo ? clearRecurrenceUndo : notice ? clearNotice : clearToast}
        action={toastAction}
        duration={undoEntry ? 5000 : undefined}
      />
      <SheetHost />
      {showSearch && <QuickSearch
        onClose={() => setShowSearch(false)}
        onOpen={openTaskAnywhere}
      />}
      {showInfo && <InfoPanel onClose={() => setShowInfo(false)} />}
      {showGoTo && <GoToPalette
        onClose={() => setShowGoTo(false)}
        onGo={goTo}
        showWaves={!offProject && !smartList && !!project && !showUsers}
      />}
      <VimStatus />
    </div>
  )
}

export function App() {
  const { enabled, session, loading } = useAuth()
  // Panoul dublu: gazda pornește direct în split la o reîncărcare cu două
  // panouri vii (`horizontal:split`); o pornire rece, sau un panou rămas după
  // ✕, pornește aplicația normală. Un panou nu e niciodată gazdă.
  const [hosting, setHosting] = useState<{ state: SplitState; boot: boolean } | null>(() => {
    if (isPane()) return null
    const st = loadSplit()
    return st ? { state: st, boot: true } : null
  })
  // Deconectat: split-ul nu supraviețuiește loginului următor.
  useEffect(() => { if (enabled && !session && !loading) { clearSplit(); setHosting(null) } }, [enabled, session, loading])

  if (loading) {
    return (
      <div id="app">
        <main>
          <div className="view">
            <p className="empty">Se încarcă…</p>
          </div>
        </main>
      </div>
    )
  }

  if (enabled && !session) return <Login />

  return (
    <HorizontalProvider>
      <UIProvider>
          <SyncBridge />
          {/* Un singur executant pe filă: în panoul dublu, gazda (vezi `ServiceWorkerBridge`). */}
          {!isPane() && <NativeBridge />}
          {!isPane() && <ServiceWorkerBridge />}
          <TaskActionsProvider>
            <VimProvider>
              {hosting ? <SplitHost initial={hosting.state} boot={hosting.boot} /> : <Shell onSplit={(st) => setHosting({ state: st, boot: false })} />}
            </VimProvider>
          </TaskActionsProvider>
      </UIProvider>
    </HorizontalProvider>
  )
}
