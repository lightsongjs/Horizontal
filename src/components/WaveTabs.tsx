import { useContext, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { useHorizontal } from '../store'
import { useUI } from '../ui'
import { useTheme } from '../theme'
import { useCanWrite, shouldIgnoreKey, useNarrow } from '../hooks'
import {
  deliveryWaves, openCounts, stepWave, totalCounts, waveLabel, waveTitle, SCRATCH,
} from '../lib/waveBar'
import type { Wave } from '../lib/types'
import { ChipPop } from './ChipPop'
import { Icon } from './Icon'
import { TabsSlot } from './tabsSlot'

/** Filtrul „Al cui" din „Listă": `null` = toți, `'none'` = nepasate, altfel un om. */
export type WhoKey = string | 'none' | null

export interface WhoFilter {
  value: WhoKey
  options: { key: WhoKey; label: string; count: number }[]
  onChange(k: WhoKey): void
}

/** Modurile vizualizării — stare a lui `OrdineView`/`ListView`, arătată aici. */
export interface ViewModes {
  tree: boolean
  onToggleTree(): void
  hideDone: boolean
  onToggleHideDone(): void
  selectMode: boolean
  onEnterSelect(): void
  onExitSelect(): void
  /** Doar în „Listă" și doar dacă proiectul are oameni (poarta din `ListView`). */
  who?: WhoFilter | null
}

/**
 * Sprintul activ, ca un singur buton în antet, lângă numele proiectului
 * (28 dec. 2026, macheta `design/elegant`; înainte era o bandă de pastile pe
 * rândul ei). Meniul ține Notițele, sprinturile cu câte sarcini deschise au și
 * gestionarea lor. Tot de aici pleacă în antet „⋯”.
 */
export function WaveTabs({ onWaveChange, modes }: { onWaveChange?: () => void; modes: ViewModes }) {
  const { waves, issues, activeWave, setActiveWave } = useHorizontal()
  const { openWaveManage, sheet, dockedIssueId } = useUI()
  const canWrite = useCanWrite()
  const narrow = useNarrow()
  const slots = useContext(TabsSlot)
  const modalOpen = sheet.kind !== 'none' && !dockedIssueId

  const delivery = useMemo(() => deliveryWaves(waves), [waves])
  const scratch = waves.find((w) => w.number === SCRATCH) ?? null
  const open = useMemo(() => openCounts(issues), [issues])
  const total = useMemo(() => totalCounts(issues), [issues])

  const choose = (n: number) => {
    if (n === activeWave) return
    setActiveWave(n)
    onWaveChange?.()
  }
  const chooseRef = useRef(choose)
  chooseRef.current = choose

  // `,` / `.` = valul anterior / următor, `V` = foaia „Valuri". Libere (vezi
  // `InfoPanel`); aceleași gărzi ca T și hjkl: nu în câmpuri, nu peste un modal.
  // Cu modul Vim pornit, valurile sunt `[` `]` / `gt` `gT` și foaia e `gv` —
  // le cere dispecerul (`src/vim.tsx`) prin `hz:wave`; `.` repetă, `V` e selecția.
  const { vim } = useTheme()
  useEffect(() => {
    if (!vim) return
    const onWave = (e: Event) => {
      const d = (e as CustomEvent<{ dir?: 1 | -1; manage?: boolean; handled: boolean }>).detail
      d.handled = true
      if (d.manage) { if (canWrite) openWaveManage(); return }
      if (!d.dir) return
      const next = stepWave(waves, activeWave, d.dir)
      if (next !== null) chooseRef.current(next)
    }
    window.addEventListener('hz:wave', onWave)
    return () => window.removeEventListener('hz:wave', onWave)
  }, [vim, waves, activeWave, canWrite, openWaveManage])

  useEffect(() => {
    if (vim) return
    const onKey = (e: KeyboardEvent) => {
      if (shouldIgnoreKey(e, modalOpen)) return
      if (e.key === ',' || e.key === '.') {
        const next = stepWave(waves, activeWave, e.key === ',' ? -1 : 1)
        e.preventDefault()
        if (next !== null) chooseRef.current(next)
      } else if ((e.key === 'v' || e.key === 'V') && canWrite) {
        e.preventDefault()
        openWaveManage()
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [waves, activeWave, modalOpen, canWrite, openWaveManage, vim])

  const items = scratch ? [scratch, ...delivery] : delivery
  return (
    <>
      {slots.sprint && items.length > 0 && createPortal(
        <>
          <SprintMenu items={items} activeWave={activeWave} open={open} total={total} narrow={narrow} onChoose={choose} onManage={canWrite ? openWaveManage : undefined} />
          <ModeChips modes={modes} />
        </>, slots.sprint)}
      {slots.tools && createPortal(<ProjectMenu modes={modes} />, slots.tools)}
    </>
  )
}

function SprintMenu({ items, activeWave, open, total, narrow, onChoose, onManage }: {
  items: Wave[]
  activeWave: number
  open: Map<number, number>
  total: Map<number, number>
  narrow: boolean
  onChoose(n: number): void
  onManage?(focus?: number | 'new'): void
}) {
  const [shown, setShown] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const active = items.find((w) => w.number === activeWave)
  const name = (w: Wave) => (w.number === SCRATCH ? w.label.trim() || 'Notițe' : waveLabel(w))
  const close = (returnFocus: boolean) => {
    setShown(false)
    if (returnFocus) btnRef.current?.focus()
  }
  return (
    <span className="sprint" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={`sprint-btn${shown ? ' open' : ''}${active?.archivedAt ? ' archived' : ''}`}
        data-wave={activeWave}
        aria-haspopup="menu"
        aria-expanded={shown}
        aria-label={`Sprint: ${active ? name(active) : 'alege'}`}
        title={active ? waveTitle(active, open.get(active.number) ?? 0, total.get(active.number) ?? 0) : undefined}
        onClick={() => setShown((o) => !o)}
      >
        {active?.archivedAt ? <Icon name="archive" size={14} label="arhivat" /> : <Icon name="wave" size={14} />}
        <span className="sprint-t">{active ? name(active) : 'Sprint'}</span>
        <Icon name="dropdown" size={14} />
      </button>
      {shown && (
        <ChipPop anchor={btnRef.current} rowRef={wrapRef} sheet={narrow} role="menu" label="Sprinturi" arrows="both" className="sprint-menu" onClose={close}>
          {items.map((w) => {
            const on = w.number === activeWave
            return (
              <button
                key={w.number}
                type="button"
                role="menuitemradio"
                aria-checked={on}
                data-wave={w.number}
                className={`fc-mi${on ? ' on' : ''}`}
                title={waveTitle(w, open.get(w.number) ?? 0, total.get(w.number) ?? 0)}
                onClick={() => { close(false); onChoose(w.number) }}
              >
                <Icon name={w.number === SCRATCH ? 'scratch' : w.archivedAt ? 'archive' : 'wave'} size={15} />
                <span className="fc-mi-t">{name(w)}</span>
                <span className="fc-mi-r">{open.get(w.number) ?? 0}</span>
                <span className="wb-over-ck">{on && <Icon name="check" size={14} />}</span>
              </button>
            )
          })}
          {onManage && (
            <>
              <div className="wb-hr" role="separator" />
              <button type="button" role="menuitem" className="fc-mi" onClick={() => { close(false); onManage('new') }}>
                <Icon name="add" size={15} /><span className="fc-mi-t">Sprint nou…</span>
              </button>
              <button type="button" role="menuitem" className="fc-mi sprint-manage" onClick={() => { close(false); onManage(activeWave) }}>
                <Icon name="settings" size={15} /><span className="fc-mi-t">Gestionează sprinturile…</span>
                {!narrow && <kbd className="wb-kbd">V</kbd>}
              </button>
            </>
          )}
        </ChipPop>
      )}
    </span>
  )
}

/** Un mod diferit de implicit, ca jeton cu ✕ — un mod uitat pornit se vede. */
function ModeChips({ modes }: { modes: ViewModes }) {
  const who = modes.who
  const whoLabel = who && who.value !== null ? who.options.find((o) => o.key === who.value)?.label ?? null : null
  return (
    <>
      {modes.tree && <ModeChip label="Arbore" onClear={modes.onToggleTree} />}
      {who && whoLabel && <ModeChip label={whoLabel} onClear={() => who.onChange(null)} />}
    </>
  )
}

function ModeChip({ label, onClear }: { label: string; onClear(): void }) {
  return (
    <button type="button" className="wb-mode" onClick={onClear} title={`Oprește: ${label}`} aria-label={`Oprește: ${label}`}>
      <span>{label}</span>
      <span className="x" aria-hidden="true"><Icon name="close" size={12} /></span>
    </button>
  )
}

/**
 * „⋯” din antetul proiectului: modurile vederii (unde vederea are) și setările
 * proiectului. Popover pe desktop, foaie de jos pe telefon (`ChipPop`).
 */
export function ProjectMenu({ modes }: { modes?: ViewModes }) {
  const canWrite = useCanWrite()
  const narrow = useNarrow()
  const { openProjectSettings } = useUI()
  const [open, setOpen] = useState(false)
  const wrapRef = useRef<HTMLSpanElement>(null)
  const btnRef = useRef<HTMLButtonElement>(null)
  const who = modes?.who
  // „Ascunde bifatele” nu intră: se ține minte și stă pornit de obicei, deci un
  // punct permanent n-ar mai semnala nimic. Urma lui e la coada listei (`HiddenDone`).
  const changed = !!modes && (modes.tree || modes.selectMode || Boolean(who && who.value !== null))

  const close = (returnFocus: boolean) => {
    setOpen(false)
    if (returnFocus) btnRef.current?.focus()
  }

  return (
    <span className="wb-more-wrap" ref={wrapRef}>
      <button
        ref={btnRef}
        type="button"
        className={`wb-more${open ? ' on' : ''}`}
        aria-label="Mai multe"
        aria-haspopup="menu"
        aria-expanded={open}
        title="Vizualizare și setări"
        onClick={() => setOpen((o) => !o)}
      >
        <Icon name="more" size={18} />
        {changed && <span className="dot" aria-hidden="true" />}
      </button>
      {open && (
        <ChipPop
          anchor={btnRef.current}
          rowRef={wrapRef}
          sheet={narrow}
          role="menu"
          label="Vizualizare"
          align="end"
          className="wb-menu"
          onClose={close}
        >
          {modes && (<>
          <div className="fc-h">Vizualizare</div>
          <button type="button" role="menuitemcheckbox" aria-checked={modes.tree} className={`fc-mi${modes.tree ? ' on' : ''}`} onClick={modes.onToggleTree}>
            <Icon name="graph" size={16} /><span className="fc-mi-t">Arbore de dependențe</span>
            {!narrow && <kbd className="wb-kbd">T</kbd>}
            <span className={`wb-tgl${modes.tree ? ' on' : ''}`} aria-hidden="true" />
          </button>
          <button type="button" role="menuitemcheckbox" aria-checked={modes.hideDone} className={`fc-mi${modes.hideDone ? ' on' : ''}`} onClick={modes.onToggleHideDone}>
            <Icon name="hide" size={16} /><span className="fc-mi-t">Ascunde bifatele</span>
            <span className={`wb-tgl${modes.hideDone ? ' on' : ''}`} aria-hidden="true" />
          </button>
          {canWrite && (
            <button
              type="button"
              role="menuitem"
              className={`fc-mi${modes.selectMode ? ' on' : ''}`}
              onClick={() => {
                if (modes.selectMode) modes.onExitSelect()
                else {
                  if (modes.tree) modes.onToggleTree()
                  modes.onEnterSelect()
                }
                close(false)
              }}
            >
              <Icon name="selectAll" size={16} />
              <span className="fc-mi-t">{modes.selectMode ? 'Ieși din selecție' : 'Selectează mai multe'}</span>
              {!narrow && <kbd className="wb-kbd">S</kbd>}
            </button>
          )}
          </>)}
          {who && (
            <>
              <div className="wb-hr" role="separator" />
              <div className="fc-h">Al cui</div>
              <div className="fc-seg wb-who" role="group" aria-label="Al cui">
                {who.options.map((o) => (
                  <button
                    type="button"
                    key={o.key ?? '__all__'}
                    className={who.value === o.key ? 'on' : ''}
                    aria-pressed={who.value === o.key}
                    onClick={() => who.onChange(o.key)}
                  >
                    {o.label} <span className="n">{o.count}</span>
                  </button>
                ))}
              </div>
            </>
          )}
          {canWrite && (
            <>
              {modes && <div className="wb-hr" role="separator" />}
              <button type="button" role="menuitem" className="fc-mi" onClick={() => { close(false); openProjectSettings() }}>
                <Icon name="settingsProject" size={16} /><span className="fc-mi-t">Setările proiectului…</span>
              </button>
            </>
          )}
        </ChipPop>
      )}
    </span>
  )
}

/** La coada listei: câte bifate ascunde „Ascunde bifatele” în valul activ, cu „Arată”. */
export function HiddenDone({ hideDone, onShow }: { hideDone: boolean; onShow(): void }) {
  const { issues, activeWave } = useHorizontal()
  const hidden = useMemo(
    () => issues.filter((i) => i.wave === activeWave && i.done).length,
    [issues, activeWave],
  )
  if (!hideDone || hidden === 0) return null
  return (
    <button type="button" className="hidden-done" onClick={onShow}>
      <Icon name="hide" size={14} />
      {hidden} {hidden === 1 ? 'bifat ascuns' : 'bifate ascunse'} · <b>Arată</b>
    </button>
  )
}
