import { Icon } from './Icon'
import { useCallback, useMemo, useRef } from 'react'
import { useHorizontal } from '../store'
import { useUI } from '../ui'
import { TicketCard } from './TicketCard'
import { WaveGate } from './WaveGate'
import { HiddenDone, WaveTabs } from './WaveTabs'
import { NoWaves } from './NoWaves'
import { BulkBar } from './BulkBar'
import { useHideDone, useOrderedLayers, useWaveActions, useVimNav } from '../hooks'
import { layerVar } from '../lib/layerColors'
import { startGroups } from '../lib/startGroups'

export function OrdineView() {
  const { waves, activeWave, blockedByObstacle, byId, project } = useHorizontal()
  const [hideDone, toggleHideDone] = useHideDone()
  const orderedLayers = useOrderedLayers(hideDone)
  const groups = useMemo(() => startGroups(orderedLayers), [orderedLayers])
  const flatLayers = useMemo(() => groups.map((g) => g.ids), [groups])

  const wa = useWaveActions()
  const { focusedId } = useVimNav(flatLayers)
  // Stabil, ca `TicketCard` (memo) să nu se randeze din nou la fiecare foaie.
  const { openEditIssue } = useUI()
  const openRef = useRef(openEditIssue)
  openRef.current = openEditIssue
  const openCard = useCallback((id: string) => openRef.current(id), [])

  const otherWaves = waves.filter((w) => w.number !== activeWave)
  const selCount = wa.selectedIds.size

  return (
    // Culoarea proiectului ajunge la bifele cardurilor prin `--pc`, fără prop
    // nou pe `TicketCard` (memo — vezi „Listele lungi nu se randează").
    <div className="panel" style={project?.accent ? ({ ['--pc' as string]: project.accent }) : undefined}>
      <WaveTabs
        onWaveChange={wa.exitSelectMode}
        modes={{
          tree: wa.treeViewActive,
          onToggleTree: wa.toggleTree,
          hideDone,
          onToggleHideDone: toggleHideDone,
          selectMode: wa.selectMode,
          onEnterSelect: wa.enterSelectMode,
          onExitSelect: wa.exitSelectMode,
        }}
      />

      <WaveGate />

      {!waves.some((w) => w.number !== 0) && orderedLayers.length === 0 ? (
        <NoWaves />
      ) : orderedLayers.length === 0 ? (
        <p className="empty">Niciun tichet în acest sprint. Apasă + ca să adaugi unul.</p>
      ) : (
        groups.map((g) => {
          const ready = g.key === 'now'
          const color = layerVar(g.i)
          // „Se poate începe" e o afirmație despre lucru de luat ACUM — un
          // tichet bifat nu mai e asta. `blockedBy` deja îl omite din hartă
          // (vezi lib/obstacles.ts), dar contorul îl număra ca „liber" în
          // loc să-l scoată din calcul; îl scoatem din ambele numere. Când
          // `hideDone` e pornit, `g.ids` deja nu conține tichete bifate, deci
          // filtrul de mai jos e un no-op — nu numără de două ori și nu dă
          // „0 din 0".
          const liveIds = g.ids.filter((id) => !byId[id]?.done)
          const freeCount = liveIds.filter((id) => !blockedByObstacle[id]?.length).length
          return (
            <div key={g.key} className={`layer ${ready ? 'ready' : ''}`} style={{ '--layer-color': color } as React.CSSProperties}>
              <div className="layer-head">
                <div className="layer-num">{g.key === 'done' ? <Icon name="check" size={13} /> : g.i + 1}</div>
                <div>
                  <h4>{g.label}</h4>
                  <div className="sub">
                    {{ now: 'Nu așteaptă nimic', next: 'După ce termini ce e mai sus', later: 'Mai are pași înainte', done: 'Gata în acest sprint' }[g.key]} ·{' '}
                    {freeCount < liveIds.length ? `se poate începe · ${freeCount} din ${liveIds.length}` : `${g.ids.length} tichete`}
                  </div>
                </div>
              </div>
              {g.ids.map((id) => (
                <TicketCard
                  key={id}
                  id={id}
                  contextWave={activeWave}
                  selectMode={!wa.treeViewActive && wa.selectMode}
                  isSelected={wa.selectedIds.has(id)}
                  onToggleSelect={wa.toggleSelected}
                  treeMode={wa.treeViewActive}
                  highlighted={wa.highlightedIds ? wa.highlightedIds.has(id) : undefined}
                  onTreeSelect={wa.handleTreeSelect}
                  focused={focusedId === id}
                  onOpen={openCard}
                />
              ))}
            </div>
          )
        })
      )}

      <HiddenDone hideDone={hideDone} onShow={toggleHideDone} />

      {wa.selectMode && (
        <BulkBar
          selCount={selCount}
          otherWaves={otherWaves}
          confirmDel={wa.confirmDel}
          onBulkMove={(w) => void wa.handleBulkMove(w)}
          onRequestDelete={wa.openConfirm}
          onConfirmDelete={() => void wa.handleBulkDelete()}
          onCancelDelete={wa.cancelConfirm}
        />
      )}
    </div>
  )
}
