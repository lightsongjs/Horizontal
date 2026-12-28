import { fromRoman, toRoman } from './roman'
import type { Issue, Wave } from './types'

/**
 * Banda de valuri din „Listă" și „Cards" (`WaveTabs.tsx`). Regulile pure stau
 * aici, ca să aibă teste: când apare banda, ce scrie pe o pastilă, ce numără,
 * ordinea de comutare și reordonarea prin tragere.
 *
 * Valul are două texte: `name` e cifra romană pe care o scrie aplicația la
 * creare (I, II…), `label` e ce scrie omul („Extindere clase 7,8,12"). Pe
 * pastilă stă eticheta; cifra rămâne în tooltip și în foaia „Valuri" — și e
 * NUMELE valului, nu poziția lui: după ștergerea valului I, „II" rămâne „II".
 */

export const PILL_MAX = 18

export const SCRATCH = 0

export function deliveryWaves<W extends Pick<Wave, 'number'>>(waves: W[]): W[] {
  return waves.filter((w) => w.number !== SCRATCH)
}

/**
 * Numele valului așa cum se AFIȘEAZĂ: „Val 1" (modul local, proiectele vechi)
 * devine „Sprint 1"; restul („III", „19/11/26", „Backlog") rămâne. Orice loc
 * care arată `w.name` trece pe aici — datele nu se rescriu.
 */
export function waveName(w: Pick<Wave, 'name'>): string {
  return w.name.replace(/^\s*val(?=\s|$)/i, 'Sprint')
}

/**
 * „Sprint III" din numele „III" (în interfață valul se cheamă sprint, din
 * 2026-11-07). „Val 1" (modul local, date vechi) devine „Sprint 1"; un nume
 * care nu e cifră („Backlog", „19/11/26") se arată ca atare.
 */
export function waveFallback(w: Pick<Wave, 'name'>): string {
  const name = w.name.trim()
  if (!name) return 'Sprint'
  const bare = name.replace(/^(val|sprint)\s+/i, '')
  return /^(\d+|[IVXLCDM]+)$/.test(bare) ? `Sprint ${bare}` : name
}

/** Eticheta valului, sau „Val III" când n-are una. */
export function waveLabel(w: Pick<Wave, 'name' | 'label'>): string {
  return w.label.trim() || waveFallback(w)
}

/** Tooltipul: cifra, eticheta întreagă și cifrele (cu bifatele, dacă diferă). */
export function waveTitle(w: Pick<Wave, 'name' | 'label'>, open: number, total: number): string {
  const label = w.label.trim()
  const head = !label ? waveFallback(w) : label === w.name.trim() ? label : `${waveName(w)} · ${label}`
  return `${head} · ${open} deschise${total !== open ? ` din ${total}` : ''}`
}

/** Tichetele DESCHISE pe val — aceeași cifră ca grupurile de sub bandă. */
export function openCounts(issues: Pick<Issue, 'wave' | 'done'>[]): Map<number, number> {
  const m = new Map<number, number>()
  for (const i of issues) if (!i.done) m.set(i.wave, (m.get(i.wave) ?? 0) + 1)
  return m
}

export function totalCounts(issues: Pick<Issue, 'wave'>[]): Map<number, number> {
  const m = new Map<number, number>()
  for (const i of issues) m.set(i.wave, (m.get(i.wave) ?? 0) + 1)
  return m
}

/**
 * Valul anterior / următor din bandă (tastele `,` și `.`). Ordinea e a benzii:
 * Notițele întâi, apoi valurile după poziție. Fără ocolire la capete — un `.`
 * apăsat de prea multe ori rămâne pe ultimul, nu sare înapoi pe Notițe.
 */
export function stepWave(waves: Pick<Wave, 'number'>[], active: number, dir: -1 | 1): number | null {
  const order = [
    ...waves.filter((w) => w.number === SCRATCH),
    ...deliveryWaves(waves),
  ].map((w) => w.number)
  const i = order.indexOf(active)
  if (i === -1) return order[0] ?? null
  const j = i + dir
  return j >= 0 && j < order.length ? order[j] : null
}

/**
 * Numele următorului val: cifra de după cea mai mare cifră folosită. Nu
 * „numărul de valuri + 1": după ștergerea lui I, cu II…IX în listă, acela ar
 * fi dat a doua oară „IX".
 */
export function nextWaveName(waves: Pick<Wave, 'number' | 'name'>[]): string {
  const delivery = deliveryWaves(waves)
  const max = delivery.reduce((m, w) => Math.max(m, fromRoman(w.name) ?? 0), 0)
  return toRoman(Math.max(max, delivery.length) + 1)
}

/**
 * Mută valul `number` pe indexul `to` (între valurile de livrare, în ordinea
 * dată) și întoarce DOAR pozițiile care se schimbă. Pozițiile existente se
 * refolosesc, redistribuite în noua ordine — așa Notițele (și orice altceva din
 * aceeași listă) nu se ating. Cu poziții duplicate (date vechi), se numără de
 * la cea mai mică în sus, ca ordinea să devină strictă.
 */
export function moveWave(
  delivery: Pick<Wave, 'number' | 'position'>[],
  number: number,
  to: number,
): { number: number; position: number }[] {
  const from = delivery.findIndex((w) => w.number === number)
  if (from === -1) return []
  const target = Math.max(0, Math.min(to, delivery.length - 1))
  if (target === from) return []
  const next = [...delivery]
  const [moved] = next.splice(from, 1)
  next.splice(target, 0, moved)
  const sorted = delivery.map((w) => w.position).sort((a, b) => a - b)
  const strict = sorted.every((p, i) => i === 0 || p > sorted[i - 1])
  const slots = strict ? sorted : sorted.map((_, i) => sorted[0] + i)
  return next
    .map((w, i) => ({ number: w.number, position: slots[i] }))
    .filter((c) => delivery.find((w) => w.number === c.number)?.position !== c.position)
}

/**
 * Valurile din taburi și din alegeri (H-17): fără cele arhivate — afară de cel
 * deschis acum (din „Arhivate", foaia „Valuri"), ca banda să arate unde ești.
 * La plecarea de pe el, dispare iar.
 */
export function visibleWaves<W extends Pick<Wave, 'number' | 'archivedAt'>>(waves: readonly W[], active: number): W[] {
  return waves.filter((w) => !w.archivedAt || w.number === active)
}

/** Valul pe care se deschide un proiect: cel memorat, dacă există și nu e arhivat; altfel primul val real. */
export function landingWave(waves: readonly Pick<Wave, 'number' | 'archivedAt'>[], remembered: number): number | null {
  const live = waves.filter((w) => !w.archivedAt)
  if (live.some((w) => w.number === remembered)) return remembered
  return (live.find((w) => w.number !== SCRATCH) ?? live[0])?.number ?? null
}
