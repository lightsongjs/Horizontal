import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import type React from 'react'
import { useHorizontal } from '../store'
import { useUI } from '../ui'
import { useAuth } from '../auth'
import { swallowNextClick } from '../hooks'
import { SMART_LISTS, type SmartListKind } from './SmartListView'
import { Icon } from './Icon'
import { ChipPop } from './ChipPop'
import { repository } from '../data'
import { logoutPlan } from '../lib/logoutPlan'
import { getAndroidBridge } from '../lib/androidBridge'
import { ProgressPie } from './ProgressPie'
import { livePins, movePin, pinKey, type PinKind } from '../lib/pins'
import { useReorderDrag } from './reorderDrag'
import { PinGlyph, PinMenu, pinLabel, pinTarget, type MenuTarget } from './NavMenu'
import { inboxProjectId } from '../lib/captureTokens'
import { inboxFirst, reorderWithInboxFirst } from '../lib/projectOrder'
import type { NavAction, SidebarMarks } from '../lib/paneProtocol'

import { BuildAge } from './BuildAge'
import { SEARCH_SHORTCUT_LABEL } from '../lib/searchShortcut'

/** Un mouse care a coborât pe o fixată devine tragere abia după atâția pixeli; până atunci e click. */
const DRAG_SLOP_PX = 5

interface SidebarProps {
  /** „Utilizatori” e deschis (din rotița de setări) — niciun proiect nu e „pe ecran”. */
  showUsers?: boolean
  onNavigate?: () => void
  smartList?: SmartListKind | null
  onSmartList?: (kind: SmartListKind) => void
  /** „Ale mele" e un ecran separat de `SmartListKind` (vezi `Screen` din
   *  App.tsx) — de-aia trei props proprii, în loc să lărgim `smartList`. */
  inboxActive?: boolean
  inboxUnread?: number
  /** Câte tichete stau acolo cu totul — ca `sl-count` de pe listele de sarcini. */
  inboxTotal?: number
  onInbox?: () => void
  /** Filtrul salvat deschis acum (ecranul `filter:<id>`), sau null. */
  filterId?: string | null
  onFilter?: (id: string) => void
  /** „+" de la titlul „Filtre" (fără id) și „Editează" din meniul unui filtru. */
  onFilterForm?: (id?: string) => void
  /** Câmpul „Caută” din capul barei (aceeași căutare ca Ctrl+K). */
  onSearch?: () => void
  /** „Împarte ecranul" (panoul dublu), jos în bară; doar de la 1200px. */
  onSplit?: () => void
  /** „Fereastră nouă" (`newWindowOpener`) — lipsă: fără buton (telefon, APK, cutie veche, panou). */
  /** „Reîncarcă” și „Taste și ajutor” din „⋯” (lipsesc în gazda panoului dublu). */
  onRefresh?: () => void
  onInfo?: () => void
  onNewWindow?: () => void
  /**
   * Panoul dublu: bara e a GAZDEI și conduce panoul cu focus. Locul „pe ecran"
   * vine din ruta panoului (`marks`), nu din store-ul gazdei (care n-are
   * niciun proiect deschis), iar ce cere bara pleacă la panou (`onNav`).
   */
  split?: {
    marks: SidebarMarks
    /** 0 = stânga, 1 = dreapta; null cu un singur panou rămas. */
    focusIx: 0 | 1 | null
    onNav: (a: NavAction) => void
    /** Butonul de jos: cu două panouri îl închide pe cel fără focus; cu unul, îl redeschide pe al doilea. */
    onToggle: () => void
  }
}

export function Sidebar({ showUsers = false, onNavigate, smartList = null, onSmartList, inboxActive = false, inboxUnread = 0, inboxTotal = 0, onInbox, filterId = null, onFilter, onFilterForm, onSearch, onSplit, onNewWindow, onRefresh, onInfo, split }: SidebarProps = {}) {
  const { projects, project: storeProject, openCountByProject, progress, selectProject, reorderProjects, smartLists, reportError, pins, movePins, savedFilters, filterCounts, assignees, myAssigneeId } = useHorizontal()
  // Meniul de fixare: click dreapta pe un rând, sau ⋮ pe rândul de proiect.
  const [menu, setMenu] = useState<MenuTarget | null>(null)
  const [moreOpen, setMoreOpen] = useState(false)
  const footRef = useRef<HTMLDivElement>(null)
  const moreRef = useRef<HTMLButtonElement>(null)
  const closeMore = (returnFocus: boolean) => { setMoreOpen(false); if (returnFocus) moreRef.current?.focus() }
  const menuAt = (kind: PinKind, ref: string, label: string) => (e: React.MouseEvent) => {
    e.preventDefault()
    setMenu({ kind, ref, label, at: { x: e.clientX, y: e.clientY } })
  }
  // În gazda panoului dublu proiectul „pe ecran" e al panoului cu focus.
  const project = split ? projects.find((p) => p.id === split.marks.projectId) ?? null : storeProject
  const other = split?.marks
  /** Punctul gri: locul panoului celălalt (macheta: „Deschis în celălalt panou"). */
  const otherDot = (on: boolean) => (on ? <span className="sidebar-other" title="Deschis în celălalt panou" /> : null)
  const pinned = livePins(pins, { projects: projects.map((p) => p.id), filters: savedFilters.map((f) => f.id) })
  // Ordinea fixatelor se trage cu mouse-ul (după `DRAG_SLOP_PX`; un click
  // rămâne click) sau Alt+↑/↓ pe rândul cu focusul. E a contului, ca fixarea:
  // `pinned_items.position`, aceeași pe telefon (pătratele din sertar).
  const pinKeys = pinned.map(pinKey)
  const livePinned = useRef(pinned)
  livePinned.current = pinned
  const refocus = useRef<string | null>(null)
  const movePinTo = (key: string, to: number) => void movePins(movePin(livePinned.current, key, to))
  const pinDrag = useReorderDrag(pinKeys, 'y', movePinTo)
  const pinGesture = useRef<{ key: string; y: number; started: boolean; pointerId: number } | null>(null)
  const pinDragLive = useRef(pinDrag)
  pinDragLive.current = pinDrag
  useEffect(() => {
    const onMove = (e: PointerEvent) => {
      const g = pinGesture.current
      if (!g || e.pointerId !== g.pointerId) return
      if (!g.started) {
        if (Math.abs(e.clientY - g.y) < DRAG_SLOP_PX) return
        g.started = true
        // Butonul ar primi click-ul de la eliberare și ar naviga.
        swallowNextClick()
        pinDragLive.current.begin(g.key, g.y)
      }
      pinDragLive.current.track(e.clientY)
    }
    const onUp = (e: PointerEvent) => {
      const g = pinGesture.current
      if (!g || e.pointerId !== g.pointerId) return
      pinGesture.current = null
      if (g.started) pinDragLive.current.end(true)
    }
    const onCancel = (e: PointerEvent) => {
      if (pinGesture.current?.pointerId !== e.pointerId) return
      pinGesture.current = null
      pinDragLive.current.end(false)
    }
    window.addEventListener('pointermove', onMove)
    window.addEventListener('pointerup', onUp)
    window.addEventListener('pointercancel', onCancel)
    return () => {
      window.removeEventListener('pointermove', onMove)
      window.removeEventListener('pointerup', onUp)
      window.removeEventListener('pointercancel', onCancel)
    }
  }, [])
  // Alt+↑/↓: rândul mutat își păstrează focusul, ca să poată merge mai departe.
  const pinOrder = pinKeys.join(',')
  useLayoutEffect(() => {
    const k = refocus.current
    if (!k) return
    refocus.current = null
    const el = pinDrag.el(k)
    if (el && document.activeElement !== el) el.focus()
  }, [pinOrder, pinDrag])
  // Pe un ecran-listă (Ale mele, un filtru) proiectul din store e doar al
  // tichetului deschis, nu ecranul — aceeași gardă ca `projectChrome`.
  const offProject = inboxActive || filterId !== null

  // Pleacă de pe orice strat (ex. Utilizatori), apoi deschide proiectul.
  const goToProject = (id: string) => {
    if (split) return split.onNav({ type: 'project', id })
    onNavigate?.(); selectProject(id)
  }
  const ui = useUI()
  const openNewProject = split ? () => split.onNav({ type: 'new-project' }) : ui.openNewProject
  const openAppSettings = split ? () => split.onNav({ type: 'settings' }) : ui.openAppSettings
  const { enabled, signOut, session, isAdmin } = useAuth()
  const who = assignees.find((a) => a.id === myAssigneeId)?.name ?? session?.user.email ?? 'Local'
  const onSignOut = async () => {
    const st = repository.sync?.status() ?? { offline: false, pending: 0 }
    const offline = st.offline || navigator.onLine === false
    // Fără rețea, signOut-ul pică și sesiunea rămâne — dar coada ar fi fost deja
    // ștearsă: omul ar fi rămas logat, fără modificările lui și fără să știe.
    // Se decide ÎNAINTE de a întreba cutia: refuzul nu depinde de ea.
    if (offline) return reportError('Deconectarea necesită rețea.')
    // Acțiunile din notificări încă netrimise de cutia Android (coada ei). Dacă
    // cutia nu răspunde în 2 s, numărul e NECUNOSCUT — nu zero: cerem confirmare.
    const android = getAndroidBridge()
    let nativePending = 0
    let nativeUnknown = false
    if (android) {
      const q = await Promise.race([
        android.status().then((x) => x.queued, () => null),
        new Promise<null>((r) => setTimeout(() => r(null), 2000)),
      ])
      if (q === null) nativeUnknown = true
      else nativePending = q
    }
    const plan = logoutPlan({ offline, pending: st.pending, nativePending: nativeUnknown ? 1 : nativePending })
    // Coada e locală: după logout nu mai are cine s-o trimită.
    if (plan === 'confirm') {
      const msg = nativeUnknown
        ? `${st.pending} modificări în pagină și, posibil, altele în aplicație, netrimise, se vor pierde. Te deconectezi?`
        : `${st.pending + nativePending} modificări netrimise se vor pierde. Te deconectezi?`
      if (!window.confirm(msg)) return
    }
    // Coada se șterge DOAR după ce serverul a încheiat sesiunea.
    const err = await signOut()
    if (err) return reportError(err)
    await repository.sync?.clear()
    // Și starea nativă: sesiunea, alarmele, planul, coada. Fără asta, telefonul
    // ar suna mai departe mementourile contului vechi. Tot DUPĂ signOut-ul reușit.
    await android?.signOut().catch(() => {})
  }
  const dragId = useRef<string | null>(null)
  const [dragOver, setDragOver] = useState<string | null>(null)
  const [filter, setFilter] = useState<'all' | 'personal' | 'work'>('all')

  // Inbox primul, oricare ar fi ordinea trasă (`inboxFirst`); restul o păstrează.
  const ordered = inboxFirst(projects)
  const visibleProjects = filter === 'all' ? ordered : ordered.filter((p) => p.type === filter)
  const inboxId = inboxProjectId(projects)

  // Chipsurile filtrează și numerele listelor inteligente: „nu-mi arăta
  // serviciul în weekend" e exact motivul pentru care există.
  const inFilter = (projectId: string) => {
    if (filter === 'all') return true
    return projects.find((p) => p.id === projectId)?.type === filter
  }
  const counts: Record<SmartListKind, number> = {
    today: smartLists.today.filter((i) => inFilter(i.projectId)).length,
    week: smartLists.week.reduce((n, d) => n + d.issues.filter((i) => inFilter(i.projectId)).length, 0),
  }
  const overdueCount = smartLists.overdue.filter((i) => inFilter(i.projectId)).length

  return (
    <aside className="sidebar">
      {onSearch && (
        <button className="sidebar-search" onClick={onSearch}>
          <Icon name="search" size={15} />
          <span>Caută</span>
          <kbd>{SEARCH_SHORTCUT_LABEL}</kbd>
        </button>
      )}
      {split && split.focusIx !== null && (
        <div className="sidebar-who" title="Ctrl+Shift+[ / Ctrl+Shift+] mută focusul între panouri">
          <span className="sidebar-mini" aria-hidden="true"><i className={split.focusIx === 0 ? 'on' : ''} /><i className={split.focusIx === 1 ? 'on' : ''} /></span>
          Navighezi panoul din {split.focusIx === 0 ? 'stânga' : 'dreapta'}
        </div>
      )}

      {/* Navigarea: Azi, 7 zile, Ale mele — fixă, deasupra fixatelor. Până
          pe 2026-11-06 „7 zile" și „Ale mele" se puteau fixa și ele, iar
          grupul „Fixate" curgea direct în listele zilei, fără graniță. */}
      <nav className="sidebar-nav" aria-label="Navigare">
        {SMART_LISTS.map(({ kind, label, icon }) => (
          <button
            key={kind}
            className={`sidebar-nav-item ${smartList === kind ? 'on' : ''}`}
            onClick={() => onSmartList?.(kind)}
          >
            <span className={`sidebar-nav-icon ${icon}`}><Icon name={icon} size={17} /></span>
            <span>{label}</span>
            {otherDot(!!other && other.otherScreen === kind)}
            {/* Restanțele nu au rând propriu: ar fi un rând gol în ziua bună.
                Trăiesc ca badge pe „Azi", fiindcă sunt o problemă de azi. */}
            {kind === 'today' && overdueCount > 0 && (
              <span className="sl-late" title={`${overdueCount} restanțe`}>{overdueCount}</span>
            )}
            {counts[kind] > 0 && <span className="sl-count">{counts[kind]}</span>}
          </button>
        ))}

        {/* „Ale mele" — cutia de pase. Nu vine din `SMART_LISTS`: n-are zi, deci
            nu se calculează layer/wave pe ea, e doar tot ce ți-a pasat cineva. */}
        <button
          className={`sidebar-nav-item ${inboxActive ? 'on' : ''}`}
          onClick={() => onInbox?.()}
        >
          <span className="sidebar-nav-icon people"><Icon name="people" size={17} /></span>
          <span>Ale mele</span>
          {otherDot(!!other && other.otherScreen === 'inbox')}
          {/* Două numere, ca pe „Azi" (restanțe + total): necititele sunt o
              chemare, totalul e mărimea listei. Necititele dispar când le-ai
              văzut; totalul rămâne cât timp tichetele sunt ale tale. */}
          {inboxUnread > 0 && <span className="sl-new" title={`${inboxUnread} necitite`}>{inboxUnread}</span>}
          {inboxTotal > 0 && <span className="sl-count">{inboxTotal}</span>}
        </button>
      </nav>

      {/* Fixatele: pe telefon sunt pătratele din sertar, aici rânduri
          obișnuite într-un grup sub navigare — aceeași ordine, aceeași țintă.
          Numai proiecte și filtre (`livePins`); fără fixate, fără titlu. */}
      {pinned.length > 0 && (
        <div className="sidebar-fixate" role="group" aria-label="Fixate">
          <div className="sidebar-section-label">Fixate</div>
          {pinned.map((p, i) => {
            const t = pinTarget(p)
            if (!t) return null
            const label = pinLabel(p, projects, savedFilters)
            const key = pinKey(p)
            const lifted = pinDrag.drag?.key === key
            const on = t.kind === 'project'
              ? !offProject && !smartList && !showUsers && project?.id === t.id
              : t.kind === 'filter' && filterId === t.id
            return (
              <button
                key={key}
                ref={pinDrag.ref(key)}
                className={`sidebar-nav-item sidebar-pinned ${on ? 'on' : ''}${lifted ? ' lift' : ''}${pinDrag.drag && !lifted ? ' shifting' : ''}`}
                style={pinDrag.offset(key) ? { transform: pinDrag.offset(key) } : undefined}
                onPointerDown={pinned.length > 1 ? (e) => {
                  if (e.pointerType !== 'mouse' || e.button !== 0) return
                  pinGesture.current = { key, y: e.clientY, started: false, pointerId: e.pointerId }
                } : undefined}
                onKeyDown={(e) => {
                  if (!e.altKey || e.ctrlKey || e.metaKey || e.shiftKey) return
                  const to = e.key === 'ArrowUp' ? i - 1 : e.key === 'ArrowDown' ? i + 1 : -1
                  if (to < 0 || to >= pinned.length) return
                  e.preventDefault()
                  refocus.current = key
                  movePinTo(key, to)
                }}
                onClick={() => {
                  if (t.kind === 'project') goToProject(t.id)
                  else if (t.kind === 'filter') onFilter?.(t.id)
                }}
                onContextMenu={menuAt(p.kind, p.ref, label)}
              >
                <span className="sidebar-nav-icon"><PinGlyph pin={p} projects={projects} filters={savedFilters} size={16} /></span>
                <span className="sidebar-pinned-name">{label}</span>
              </button>
            )
          })}
        </div>
      )}

      {/* Doar filtrele și proiectele derulează; cine ești, căutarea și listele
          zilei rămân pe loc (pe telefon sertarul derulează tot). */}
      <div className="sidebar-scroll">
      {/* Filtrele salvate: „+" la titlu, ca un rând de adăugare să nu stea
          între ele. Personale — fiecare cont își vede doar filtrele lui. */}
      <div className="sidebar-section-label sidebar-section-row">
        <span>Filtre</span>
        <button type="button" className="sidebar-section-add" onClick={() => onFilterForm?.()} aria-label="Filtru nou" title="Filtru nou">
          <Icon name="add" size={14} />
        </button>
      </div>
      {savedFilters.map((f) => (
        <button
          key={f.id}
          className={`sidebar-nav-item ${filterId === f.id ? 'on' : ''}`}
          onClick={() => onFilter?.(f.id)}
          onContextMenu={menuAt('filter', f.id, f.name)}
        >
          <span className="sidebar-nav-icon"><Icon name={f.icon} size={17} /></span>
          <span className="sidebar-pinned-name">{f.name}</span>
          {otherDot(!!other && other.otherScreen === `filter:${f.id}`)}
          {filterCounts[f.id] > 0 && <span className="sl-count">{filterCounts[f.id]}</span>}
        </button>
      ))}

      {/* „+" la titlu, ca la filtre. Înainte „Proiect nou" stătea doar în
          piciorul barei, și numai fără proiect deschis — de când „Toate
          proiectele" a ieșit (2026-10-15) nu mai rămânea aproape niciodată
          vizibil. Proiectul nou e numai al adminului. */}
      <div className="sidebar-section-label sidebar-section-row">
        <span>Proiecte</span>
        {isAdmin && (
          <button type="button" className="sidebar-section-add" onClick={openNewProject} aria-label="Proiect nou" title="Proiect nou">
            <Icon name="add" size={14} />
          </button>
        )}
      </div>

      <div className="sidebar-seg" role="tablist">
        {(['all', 'personal', 'work'] as const).map((f) => (
          <button key={f} role="tab" aria-selected={filter === f} className={filter === f ? 'on' : ''} onClick={() => setFilter(f)}>
            {f === 'all' ? 'Toate' : f === 'personal' ? 'Personal' : 'Serviciu'}
          </button>
        ))}
      </div>

      <div className="sidebar-proj-list">
        {visibleProjects.map((p) => {
          const open = openCountByProject[p.id] ?? 0
          const isActive = !smartList && project?.id === p.id
          return (
            <div
              key={p.id}
              className={`sidebar-proj-item ${isActive ? 'on' : ''} ${dragOver === p.id ? 'drag-over' : ''}`}
              draggable={p.id !== inboxId}
              onDragStart={(e) => { dragId.current = p.id; e.dataTransfer.effectAllowed = 'move' }}
              onDragOver={(e) => {
                // Un fișier tras deasupra ține de zona de attachment, nu de
                // reordonarea proiectelor — nu-l tratăm ca drop de reordonare.
                if (e.dataTransfer.types.includes('Files')) return
                e.preventDefault(); setDragOver(p.id)
              }}
              onDragLeave={() => setDragOver(null)}
              onDrop={(e) => {
                if (e.dataTransfer.types.includes('Files')) return
                e.preventDefault()
                setDragOver(null)
                if (!dragId.current || dragId.current === p.id) return
                // Ordinea AFIȘATĂ (cu Inbox primul): lăsat peste Inbox, un
                // proiect trece imediat după el; Inbox însuși nu se trage.
                const next = reorderWithInboxFirst(projects, dragId.current, p.id)
                if (next) reorderProjects(next)
                dragId.current = null
              }}
              onDragEnd={() => { setDragOver(null); dragId.current = null }}
              onContextMenu={menuAt('project', p.id, p.name)}
            >
              {p.id === inboxId
                ? <span className="sidebar-drag-handle" aria-hidden="true" style={{ visibility: 'hidden' }}><Icon name="drag" size={15} /></span>
                : <span className="sidebar-drag-handle" title="Trage pentru a reordona" aria-label="Trage pentru a reordona"><Icon name="drag" size={15} /></span>}
              <button className="sidebar-proj-btn" onClick={() => goToProject(p.id)}>
                <ProgressPie project={p} pct={progress[p.id] ?? 0} />
                <span className="sidebar-proj-name">{p.name}</span>
                {otherDot(!!other && other.otherProjectId === p.id)}
                {/* Câte sarcini deschise are — procentul de gata nu ajuta la nimic aici. */}
                {open > 0 && <span className="sidebar-proj-pct">{open}</span>}
              </button>
              <button
                type="button"
                className="sidebar-row-menu"
                aria-label={`Meniu: ${p.name}`}
                title="Fixează / desprinde"
                onClick={(e) => setMenu({ kind: 'project', ref: p.id, label: p.name, at: { x: e.clientX, y: e.clientY } })}
              >
                <Icon name="menu" size={14} />
              </button>
            </div>
          )
        })}
        {visibleProjects.length === 0 && (
          <p className="sidebar-empty">{filter === 'all' ? 'Niciun proiect încă' : 'Niciun proiect în această categorie'}</p>
        )}
      </div>

      </div>

      <div className="sidebar-footer-row" ref={footRef}>
        <button className="sidebar-nav-item sidebar-settings" onClick={openAppSettings}>
          <span className="sidebar-nav-icon"><Icon name="settingsApp" size={17} /></span>
          <span>Setări</span>
        </button>
        {(split || onSplit) && (
          <button
            className={`sidebar-theme-btn sidebar-split-btn${split?.focusIx !== null && split ? ' on' : ''}`}
            onClick={split ? split.onToggle : onSplit}
            aria-pressed={!!split && split.focusIx !== null}
            aria-label={split && split.focusIx !== null ? 'Un singur panou' : 'Împarte ecranul'}
            title={split && split.focusIx !== null ? 'Un singur panou' : 'Împarte ecranul'}
          >
            <Icon name="split" size={16} />
          </button>
        )}
        <button ref={moreRef} className="sidebar-theme-btn sidebar-more-btn" onClick={() => setMoreOpen((o) => !o)} aria-haspopup="menu" aria-expanded={moreOpen} aria-label="Mai multe" title="Mai multe">
          <Icon name="more" size={17} />
        </button>
        {moreOpen && (
          <ChipPop anchor={moreRef.current} rowRef={footRef} sheet={false} role="menu" label="Mai multe" align="end" className="sidebar-more-menu" onClose={closeMore}>
            <div className="sidebar-more-who">{who}<BuildAge /></div>
            {onRefresh && (
              <button type="button" role="menuitem" className="fc-mi" onClick={() => { closeMore(false); onRefresh() }}>
                <Icon name="refresh" size={15} /><span className="fc-mi-t">Reîncarcă</span>
              </button>
            )}
            {onInfo && (
              <button type="button" role="menuitem" className="fc-mi" onClick={() => { closeMore(false); onInfo() }}>
                <Icon name="help" size={15} /><span className="fc-mi-t">Taste și ajutor</span>
              </button>
            )}
            {onNewWindow && (
              <button type="button" role="menuitem" className="fc-mi" onClick={() => { closeMore(false); onNewWindow() }}>
                <Icon name="newWindow" size={15} /><span className="fc-mi-t">Fereastră nouă</span>
              </button>
            )}
            {enabled && (
              <button type="button" role="menuitem" className="fc-mi" onClick={() => { closeMore(false); void onSignOut().catch((e) => reportError(e instanceof Error ? e.message : String(e))) }}>
                <Icon name="logout" size={15} /><span className="fc-mi-t">Deconectare</span>
              </button>
            )}
          </ChipPop>
        )}
      </div>
      {menu && (
        <PinMenu
          target={menu}
          onClose={() => setMenu(null)}
          onEdit={menu.kind === 'filter' ? () => onFilterForm?.(menu.ref) : undefined}
        />
      )}
    </aside>
  )
}
