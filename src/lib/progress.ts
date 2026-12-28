/**
 * Cât la sută din fiecare proiect e gata. Un proiect început nu arată gol, iar
 * unul cu ceva rămas nu arată plin: rotunjirea n-are voie să mintă la capete.
 */
export function progressByProject(open: Record<string, number>, done: Record<string, number>): Record<string, number> {
  const out: Record<string, number> = {}
  for (const id of new Set([...Object.keys(open), ...Object.keys(done)])) {
    const d = done[id] ?? 0
    const total = d + (open[id] ?? 0)
    if (total === 0 || d === 0) { out[id] = 0; continue }
    out[id] = d === total ? 100 : Math.min(97, Math.max(5, Math.round((d / total) * 100)))
  }
  return out
}
