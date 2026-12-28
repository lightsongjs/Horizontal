import { memo } from 'react'
import { useHorizontal } from '../store'
import { useCanWrite } from '../hooks'
import { DueChip, UrgentMark } from './DueChip'
import { TaskProgress, hasTasks } from './TaskProgress'
import { ObstacleChip } from './ObstacleChip'
import { TitleText, openTitleLink } from './TitleText'
import { Icon } from './Icon'
import { displayIssueId } from '../lib/issueId'

interface Props {
  id: string
  contextWave: number
  selectMode?: boolean
  isSelected?: boolean
  onToggleSelect?: (id: string) => void
  treeMode?: boolean
  highlighted?: boolean
  onTreeSelect?: (id: string) => void
  focused?: boolean
  /** Deschiderea tichetului. Prop stabil, nu `useUI()`: contextul UI se
   *  schimbă la orice deschidere de foaie și ar fi randat din nou fiecare card. */
  onOpen(id: string): void
}

/** `memo`: deschiderea unei foi nu mai randează din nou tot valul. */
export const TicketCard = memo(function TicketCard({ id, contextWave, selectMode, isSelected, onToggleSelect, treeMode, highlighted, onTreeSelect, focused, onOpen }: Props) {
  const { byId, stateOf, toggleDone, themeOf, blockedByObstacle, assignees, assigneeShort } = useHorizontal()
  const canWrite = useCanWrite()
  const it = byId[id]
  if (!it) return null

  const state = stateOf(id)
  const theme = it.theme ? themeOf(it.theme) : undefined
  const deps = it.deps ?? []
  const sameWave = deps.filter((d) => byId[d]?.wave === contextWave)
  const crossWave = deps.filter((d) => byId[d] && byId[d].wave !== contextWave)
  const obstructed = Boolean(blockedByObstacle[id]?.length)
  const holder = it.assigneeId ? assignees.find((a) => a.id === it.assigneeId) : undefined

  const handleClick = (e: React.MouseEvent) => {
    if (treeMode) {
      onTreeSelect?.(id)
    } else if (selectMode) {
      onToggleSelect?.(id)
    } else if (!openTitleLink(e)) {
      onOpen(id)
    }
  }

  const treeClass = treeMode
    ? highlighted === undefined
      ? ''
      : highlighted
        ? ' tree-highlight'
        : ' tree-dim'
    : ''

  return (
    <button
      // Same class grammar as ListView.tsx (row variant) — keep in sync.
      className={`tk ${state}${isSelected ? ' selected' : ''}${selectMode ? ' in-select' : ''}${treeClass}${focused ? ' vim-focused' : ''}${obstructed ? ' blocat' : ''}`}
      onClick={handleClick}
      data-title={it.title}
      data-issue-id={id}
    >
      <span
        className="tk-check"
        role="checkbox"
        aria-checked={selectMode ? isSelected : it.done}
        aria-label={selectMode ? (isSelected ? 'Deselectează' : 'Selectează') : (it.done ? 'Marchează nefăcut' : 'Marchează gata')}
        onClick={(e) => {
          e.stopPropagation()
          if (treeMode) return
          if (selectMode) onToggleSelect?.(id)
          else if (canWrite) void toggleDone(id)
        }}
      >
        {selectMode
          ? <Icon name={isSelected ? 'done' : 'notDone'} size={17} />
          : (
            <span className={`ck${it.done ? ' on' : ''}${it.urgent && !it.done ? ' urg' : ''}`}>
              {it.done && <Icon name="check" size={12} />}
            </span>
          )}
      </span>
      <div className="tk-meta">
        {theme && <span className="theme-dot" style={{ background: theme.color }} />}
        <span className="tk-id">{displayIssueId(id)}</span>
        {theme && <span className="tk-theme">{theme.name}</span>}
        {/* Cine ține tichetul, la capătul rândului de meta: o literă când
            nimeni nu se ciocnește, două-trei când da (vezi `shortLabels`).
            Numele întreg stă în `title` — pastila e un semn, nu o etichetă. */}
        {it.urgent && !it.done && <UrgentMark />}
        {holder && (
          <span className="tk-who" title={holder.name}>{assigneeShort[holder.id] ?? '?'}</span>
        )}
      </div>
      <h5><TitleText title={it.title} /></h5>
      {(sameWave.length > 0 || crossWave.length > 0 || it.dueAt || obstructed || hasTasks(it.desc)) && (
        <span className="tk-sub">
          <TaskProgress desc={it.desc} />
          {sameWave.length > 0 && <span className="dep"><Icon name="dep" size={13} /> {sameWave.join(', ')}</span>}
          {crossWave.length > 0 && <span className="tk-children">+{crossWave.length} din alt sprint</span>}
          <DueChip issue={it} />
          <ObstacleChip issueId={id} />
        </span>
      )}
    </button>
  )
})
