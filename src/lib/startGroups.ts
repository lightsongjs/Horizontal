// Grupurile din „Listă” și „Cards”: în loc de „Layer 2, 3, 4” (decizia omului,
// 28 dec. 2026) — „Poți începe acum”, „Urmează”, „Mai târziu”, iar la coadă
// „Terminate”. Motorul (`engine.ts`) și fixtures-urile lui rămân neatinse:
// layerul lui numără și dependențele bifate, deci o sarcină deja deblocată ar fi
// rămas la „Urmează”. Aici se numără doar ce mai e de făcut. Pur, cu teste.
import type { OrderedLayer } from './ordering'
import type { Issue, Layers } from './types'
import { layerKeys } from './engine'

export type StartGroupKey = 'now' | 'next' | 'later' | 'done'
export interface StartGroup { key: StartGroupKey; label: string; ids: string[]; /** Locul grupului, și culoarea lui (`layerVar`). */ i: number }

const NAMES: { key: StartGroupKey; label: string }[] = [
  { key: 'now', label: 'Poți începe acum' },
  { key: 'next', label: 'Urmează' },
  { key: 'later', label: 'Mai târziu' },
  { key: 'done', label: 'Terminate' },
]

/** Ce așteaptă tichetul în sprintul lui: dependențele nefăcute (alt sprint nu blochează). */
export function waitingOn(issue: Issue, byId: Record<string, Issue>): Issue[] {
  if (issue.done) return []
  return issue.deps.map((d) => byId[d]).filter((d): d is Issue => !!d && !d.done && d.wave === issue.wave)
}

/**
 * Layerele motorului, reașezate pe cele patru grupuri (indexul = `NAMES`).
 * Layerele vin în ordinea adâncimii, deci la fiecare tichet dependențele lui
 * din sprint sunt deja calculate.
 */
export function startLayers(layers: Layers, byId: Record<string, Issue>): Layers {
  const steps: Record<string, number> = {}
  const out: Layers = {}
  for (const L of layerKeys(layers)) {
    for (const id of layers[L]) {
      const it = byId[id]
      if (!it) continue
      const waits = waitingOn(it, byId)
      steps[id] = waits.length ? 1 + Math.max(...waits.map((w) => steps[w.id] ?? 0)) : 0
      const at = it.done ? 3 : Math.min(steps[id], 2)
      ;(out[at] ??= []).push(id)
    }
  }
  return out
}

/** Numele grupurilor peste straturile deja ordonate (`buildOrderedLayers(startLayers(…))`). */
export function startGroups(ordered: OrderedLayer[]): StartGroup[] {
  return ordered.map(({ L, ids }) => ({ ...NAMES[L], ids, i: L }))
}
