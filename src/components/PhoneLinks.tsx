import { useState } from 'react'
import { useHorizontal } from '../store'
import { useUI } from '../ui'
import { detectCycle } from '../lib/engine'
import { fold } from '../lib/text'
import { errorMessage } from '../lib/errorMessage'
import type { Issue } from '../lib/types'
import { Icon } from './Icon'

type Row = 'need' | 'block' | 'obst'

/**
 * „Necesită / Blochează / Obstacole” în foaia de telefon: mereu la vedere, cu
 * câmp pe fiecare rând, ca în formularul de pe laptop (omul, 28 dec. 2026).
 * Foaia n-are buton de salvare, deci fiecare gest se scrie imediat — de aici
 * verificarea de ciclu ÎNAINTE de scriere, nu la salvare.
 */
export function PhoneLinks({ issue, canWrite }: { issue: Issue; canWrite: boolean }) {
  const { byId, issues, obstacles, obstaclesOf, updateIssue, createIssue, createObstacle, setIssueObstacles } = useHorizontal()
  const { pushSheet, showToast } = useUI()
  const [at, setAt] = useState<Row | null>(null)
  const [q, setQ] = useState('')
  const [busy, setBusy] = useState(false)
  // Legăturile se știu doar cât proiectul tichetului e cel deschis.
  if (!byId[issue.id]) return null

  const need = issue.deps.flatMap((id) => byId[id] ?? [])
  const block = issues.filter((i) => i.deps.includes(issue.id))
  const obst = obstaclesOf(issue.id)
  const text = q.trim()

  const write = async (fn: () => Promise<unknown>) => {
    if (busy) return
    setBusy(true)
    try { await fn(); setQ('') } catch (e) { showToast(errorMessage(e)) } finally { setBusy(false) }
  }
  /** `on` are nevoie de `dep`. Întoarce false (cu mesaj) dacă s-ar închide un cerc. */
  const linkable = (on: string, dep: string) => {
    const cycle = detectCycle(issues.map((i) => (i.id === on ? { ...i, deps: [...i.deps, dep] } : i)))
    if (cycle) showToast(`Ar fi un cerc: ${cycle.map((id) => byId[id]?.title ?? id).join(' → ')}`)
    return !cycle
  }
  const add = (row: Row, id: string) => write(async () => {
    if (row === 'obst') return setIssueObstacles(issue.id, [...obst.map((o) => o.id), id])
    const [on, dep] = row === 'need' ? [issue.id, id] : [id, issue.id]
    if (linkable(on, dep)) await updateIssue(on, { deps: [...byId[on].deps, dep] })
  })
  const create = (row: Row) => write(async () => {
    if (row === 'obst') {
      const o = await createObstacle({ title: text })
      if (o) await setIssueObstacles(issue.id, [...obst.map((x) => x.id), o.id])
      return
    }
    const made = await createIssue({
      projectId: issue.projectId, title: text, desc: '', theme: issue.theme, wave: issue.wave,
      deps: row === 'block' ? [issue.id] : [],
    })
    if (row === 'need') await updateIssue(issue.id, { deps: [...issue.deps, made.id] })
  })
  const remove = (row: Row, id: string) => write(() => (
    row === 'obst' ? setIssueObstacles(issue.id, obst.filter((o) => o.id !== id).map((o) => o.id))
      : row === 'need' ? updateIssue(issue.id, { deps: issue.deps.filter((d) => d !== id) })
        : updateIssue(id, { deps: byId[id].deps.filter((d) => d !== issue.id) })
  ))

  const rows: { key: Row; label: string; items: { id: string; title: string; done?: boolean }[] }[] = [
    { key: 'need', label: 'Necesită', items: need },
    { key: 'block', label: 'Blochează', items: block },
    { key: 'obst', label: 'Obstacole', items: obst },
  ]
  return (
    <div className="lk">
      {rows.map((r) => {
        if (!canWrite && r.items.length === 0) return null
        const active = at === r.key
        const pool: { id: string; title: string }[] = r.key === 'obst' ? obstacles : issues.filter((i) => i.id !== issue.id && !i.done)
        const found = active && text
          ? pool.filter((i) => !r.items.some((x) => x.id === i.id) && fold(i.title).includes(fold(text))).slice(0, 6)
          : []
        const exact = found.some((i) => fold(i.title) === fold(text))
        return (
          <div className="lk-row" key={r.key} role="group" aria-label={r.label}>
            <span className="lk-l">{r.label}</span>
            <div className="lk-v">
              {r.items.map((i) => (
                <div className="lk-it" key={i.id}>
                  <button
                    type="button"
                    className={`dep-card-body${i.done ? ' done' : ''}`}
                    onClick={() => pushSheet(r.key === 'obst' ? { kind: 'obstacle-form', obstacleId: i.id } : { kind: 'issue', issueId: i.id })}
                  >{i.title}</button>
                  {canWrite && (
                    <button type="button" className="lk-x" aria-label={`Scoate: ${i.title}`} onClick={() => void remove(r.key, i.id)}>
                      <Icon name="close" size={14} />
                    </button>
                  )}
                </div>
              ))}
              {canWrite && (
                <div className="lk-add">
                  <input
                    className="lk-in"
                    value={active ? q : ''}
                    placeholder={r.items.length ? '+ încă unul' : r.key === 'obst' ? '+ obstacol' : '+ task'}
                    aria-label={`${r.label}: adaugă`}
                    autoComplete="off"
                    autoCorrect="off"
                    enterKeyHint="done"
                    onFocus={() => { if (!active) { setAt(r.key); setQ('') } }}
                    onChange={(e) => { setAt(r.key); setQ(e.target.value) }}
                    onKeyDown={(e) => {
                      if (e.key !== 'Enter' || !text) return
                      e.preventDefault()
                      if (found[0]) void add(r.key, found[0].id)
                      else void create(r.key)
                    }}
                  />
                  {active && text && (
                    <div className="lk-found" onPointerDown={(e) => e.preventDefault()}>
                      {found.map((i) => (
                        <button key={i.id} type="button" className="dep-dd-item" onClick={() => void add(r.key, i.id)}>
                          <span className="dep-dd-title">{i.title}</span>
                        </button>
                      ))}
                      {!exact && (
                        <button type="button" className="dep-dd-create" onClick={() => void create(r.key)}>
                          <span className="dep-dd-plus">+</span>Creează <strong>«{text}»</strong>
                        </button>
                      )}
                    </div>
                  )}
                </div>
              )}
            </div>
          </div>
        )
      })}
    </div>
  )
}
