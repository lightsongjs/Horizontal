import { useHorizontal } from '../store'

/**
 * Linia de sub „Azi”: se umple pe măsură ce termini, o bucată de sarcină, în
 * culoarea proiectului ei. Fără procente: arată cât mai e, nu cât de bun ești.
 */
export function DayLine() {
  const { smartLists, projects } = useHorizontal()
  const done = smartLists.doneToday
  const total = done.length + smartLists.today.length + smartLists.overdue.length
  if (total === 0) return null
  return (
    <div className="day-line" role="img" aria-label={`${done.length} din ${total} terminate azi`}>
      {done.map((i) => (
        <i key={i.id} style={{ width: `${100 / total}%`, ['--pc' as string]: projects.find((p) => p.id === i.projectId)?.accent ?? undefined }} />
      ))}
    </div>
  )
}
