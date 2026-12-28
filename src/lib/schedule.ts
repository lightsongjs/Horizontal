// Logica pură de timp pentru modul To-Do: ce e „azi", ce e restant, în ce
// ordine se așază sarcinile unei zile. Fără I/O, fără React — testată pe
// fixtures, ca `engine.ts`.
//
// Toate deciziile se iau în ziua LOCALĂ a userului. „Azi" nu e un interval UTC:
// la 01:00 în București, UTC e încă ieri. De asta nimic de aici nu compară
// string-uri ISO între ele — se compară timpi și se bucketizează pe zile locale.

import type { Issue } from './types'
import { isDormant } from './routines'
import { comparePinned, isPinnedOpen } from './pinned'
import type { DueRange } from '../data/repository'

/**
 * Câmpurile de timp ale unui tichet fără scadență. Un tichet de proiect nu are
 * scadență; o sarcină o primește explicit. Constanta ține seed-ul și
 * fixture-urile sincronizate cu modelul: un câmp nou se adaugă o dată, aici,
 * nu în fiecare obiect literal.
 */
export const NO_SCHEDULE = {
  dueAt: null,
  allDay: true,
  remindAt: null,
  rrule: null,
  pingEvery: null,
  // Nu e o dată de scadență, dar e tot un câmp „de timp" pe care orice tichet
  // nou îl are gol: stă aici ca literalele (seed, fixtures) să-l primească o
  // dată, nu în fiecare obiect. Vezi `pinnedAt` în `types.ts`.
  pinnedAt: null,
} satisfies Pick<Issue, 'dueAt' | 'allDay' | 'remindAt' | 'rrule' | 'pingEvery' | 'pinnedAt'>

export function startOfLocalDay(d: Date): Date {
  const x = new Date(d)
  x.setHours(0, 0, 0, 0)
  return x
}

export function addDays(d: Date, n: number): Date {
  const x = new Date(d)
  x.setDate(x.getDate() + n)
  return x
}

/** Câte zile locale sunt între ziua lui `iso` și ziua lui `now`. 0 = azi, 1 = mâine. */
export function dayOffset(iso: string, now: Date): number {
  const a = startOfLocalDay(new Date(iso)).getTime()
  const b = startOfLocalDay(now).getTime()
  // Rotunjire, nu împărțire exactă: la trecerea la ora de vară o zi locală are
  // 23 sau 25 de ore, deci diferența nu e un multiplu de 86400000.
  return Math.round((a - b) / 86_400_000)
}

/** Ora din scadență e reală doar dacă sarcina nu e de zi întreagă. */
export function hasTime(issue: Pick<Issue, 'dueAt' | 'allDay'>): boolean {
  return !!issue.dueAt && !issue.allDay
}

/**
 * Restanță = nefinalizată și trecută. Pentru o sarcină cu oră, „trecut"
 * înseamnă chiar ora ei. Pentru una de zi întreagă înseamnă o zi ANTERIOARĂ:
 * altfel orice sarcină de azi fără oră ar fi restantă de la 00:00, adică toată
 * ziua în care trebuia făcută.
 */
export function isOverdue(issue: Pick<Issue, 'dueAt' | 'allDay' | 'done'>, now: Date): boolean {
  if (issue.done || !issue.dueAt) return false
  if (issue.allDay) return dayOffset(issue.dueAt, now) < 0
  return new Date(issue.dueAt).getTime() < now.getTime()
}

/**
 * Fereastra pe care o cere aplicația de la depozit: tot ce e nefinalizat cu
 * scadență înainte de sfârșitul ultimei zile din „7 zile" (azi + 7, deci `to`
 * = începutul zilei a opta, exclusiv), plus bifatele de azi încolo.
 * O singură interogare hrănește „Azi", „7 zile" și numerele din sidebar.
 */
export function smartListRange(now: Date): DueRange {
  const today = startOfLocalDay(now)
  return {
    to: addDays(today, WEEK_LAST_OFFSET + 1).toISOString(),
    doneFrom: today.toISOString(),
  }
}

/**
 * Fereastra de 7 zile a widget-ului (`agenda.ts`) și a filtrelor salvate
 * („în 7 zile" = azi + următoarele șase). NU e fereastra listei „7 zile" din
 * aplicație — aceea începe de mâine (`WEEK_FIRST_OFFSET`..`WEEK_LAST_OFFSET`).
 * Widget-ul are propria grupare în `core/Agenda.kt`, cu fixtures comune.
 */
export const SMART_LIST_DAYS = 7

/**
 * Lista „7 zile" = mâine + următoarele șase: zilele +1..+7 (decizia omului,
 * 2026-10-14). Azi și restanțele stau în „Azi", nu se repetă aici.
 */
export const WEEK_FIRST_OFFSET = 1
export const WEEK_LAST_OFFSET = 7

/**
 * Ordinea unui grup din „Azi" / „7 zile" (și din Restanțe):
 *  1. URGENTELE, oricum ar fi — între ele, cele cu oră cronologic, apoi cele
 *     fără oră;
 *  2. sarcinile CU ORĂ, cronologic;
 *  3. la final cele FĂRĂ ORĂ (toată ziua).
 *
 * De ce așa (decizia omului, 2026-10-11): lista e ordinea în care se fac
 * lucrurile. Urgentul se face primul, fiindcă de-aia e urgent; apoi ce are o
 * oră fixă, în ordinea orelor; „cândva azi" umple golurile, deci stă la coadă,
 * nu deasupra unei ședințe de la 9.
 *
 * Ziua rămâne criteriu, dar ÎN INTERIORUL fiecărui nivel de urgență: lista de
 * restanțe se întinde pe mai multe zile, iar acolo o restanță veche rămâne
 * deasupra uneia de ieri (cea mai veche primul). Într-un grup de o singură zi
 * ziua e aceeași pentru toate și ordinea e exact cea de mai sus.
 *
 * Oglindit în `core/Agenda.kt` (`order`), cu fixtures comune.
 */
export function compareDue(a: Issue, b: Issue): number {
  if (a.urgent !== b.urgent) return a.urgent ? -1 : 1
  const at = a.dueAt ? new Date(a.dueAt).getTime() : 0
  const bt = b.dueAt ? new Date(b.dueAt).getTime() : 0
  const ad = a.dueAt ? startOfLocalDay(new Date(a.dueAt)).getTime() : 0
  const bd = b.dueAt ? startOfLocalDay(new Date(b.dueAt)).getTime() : 0
  if (ad !== bd) return ad - bd
  if (hasTime(a) !== hasTime(b)) return hasTime(a) ? -1 : 1
  if (at !== bt) return at - bt
  return a.id.localeCompare(b.id)
}

export interface SmartLists {
  /**
   * Fixatele deschise care sunt oricum în „Azi" (restanțe sau azi) — grupul
   * „Fixate", primul, deasupra restanțelor și a urgentelor. Cel fixat cel mai
   * recent primul. E o ORDINE peste `overdue`/`today`, nu o listă în plus:
   * aceleași tichete sunt și acolo (deci numerele rămân exact cele fără
   * fixare), iar ecranul le scoate din grupul zilei (`unpinned`) ca să nu le
   * arate de două ori. Ca Pin din TickTick: fixarea nu aduce nimic într-o listă.
   */
  pinned: Issue[]
  /** La fel pentru „7 zile": fixatele din zilele +1..+7, grupul „Fixate" de sus. */
  weekPinned: Issue[]
  /** Nefinalizate, scadență trecută. Cel mai vechi primul. Fixatele incluse. */
  overdue: Issue[]
  /** Nefinalizate cu scadență azi. Fixatele incluse. */
  today: Issue[]
  /**
   * Zilele +1..+7 (de mâine, șapte zile), fiecare cu sarcinile ei
   * nefinalizate. Nici azi, nici restanțele nu intră: ele sunt în „Azi".
   * Fixatele incluse (vezi `weekPinned`).
   */
  week: { offset: number; date: Date; issues: Issue[] }[]
  /** Bifate azi — pentru secțiunea colapsată din lista de azi. */
  doneToday: Issue[]
}

/**
 * Taie o listă de tichete cu scadență în listele inteligente.
 *
 * Restanțele apar NUMAI în `overdue`, niciodată în `today` sau în `week`: o
 * restanță e o problemă de azi, dar „7 zile" e o listă despre ce urmează —
 * de mâine încolo, deci nici sarcinile de azi nu se dublează acolo.
 * Dublarea ar face ca aceeași sarcină să fie numărată de două ori în badge-uri.
 *
 * Rutinele (`routines` = proiecte „doar mementouri") lipsesc până sună.
 *
 * Fixatele (`pinnedAt`) NU schimbă nimic din regula de mai sus — ca Pin din
 * TickTick, fixarea doar ORDONEAZĂ o listă din care tichetul face oricum parte
 * (decizia omului, 2026-10-17, a doua versiune). `pinned`/`weekPinned` sunt
 * extrase din listele gata făcute: fără scadență, dincolo de fereastră sau
 * rutină adormită = nicăieri, ca orice tichet.
 * Spec: docs/superpowers/specs/2026-10-17-sarcini-fixate-design.md.
 */
export function buildSmartLists(issues: Issue[], now: Date, routines: Set<string> = new Set()): SmartLists {
  const overdue: Issue[] = []
  const byOffset = new Map<number, Issue[]>()
  const doneToday: Issue[] = []

  for (const it of issues) {
    if (!it.dueAt) continue
    const off = dayOffset(it.dueAt, now)
    if (it.done) {
      if (off === 0) doneToday.push(it)
      continue
    }
    if (isDormant(it, routines, now)) continue
    if (isOverdue(it, now)) {
      overdue.push(it)
      continue
    }
    if (off >= 0 && off <= WEEK_LAST_OFFSET) {
      const bucket = byOffset.get(off)
      if (bucket) bucket.push(it)
      else byOffset.set(off, [it])
    }
  }

  overdue.sort(compareDue)
  doneToday.sort(compareDue)
  const today = startOfLocalDay(now)
  const week = Array.from({ length: WEEK_LAST_OFFSET - WEEK_FIRST_OFFSET + 1 }, (_, i) => {
    const offset = WEEK_FIRST_OFFSET + i
    return { offset, date: addDays(today, offset), issues: (byOffset.get(offset) ?? []).sort(compareDue) }
  })

  const todayList = (byOffset.get(0) ?? []).sort(compareDue)
  const pinnedOf = (list: Issue[]) => list.filter(isPinnedOpen).sort(comparePinned)
  return {
    pinned: pinnedOf([...overdue, ...todayList]),
    weekPinned: pinnedOf(week.flatMap((d) => d.issues)),
    overdue,
    today: todayList,
    week,
    doneToday,
  }
}

// ── Punte către <input type="date"> și <input type="time"> ──────────────────
// Inputurile native vorbesc în ora LOCALĂ, modelul în ISO-UTC. Toată conversia
// stă aici, ca nicio componentă să nu improvizeze un `slice(0, 10)` pe un ISO —
// care ar da ziua UTC, adică ziua greșită pentru jumătate din zi.

const pad = (n: number) => String(n).padStart(2, '0')

/** ISO → `YYYY-MM-DD` în ziua locală. */
export function toDateInput(iso: string): string {
  const d = new Date(iso)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

/** ISO → `HH:MM` local. */
export function toTimeInput(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getHours())}:${pad(d.getMinutes())}`
}

/**
 * Valorile din inputuri → câmpurile modelului.
 *
 * Ora goală înseamnă **toată ziua**, iar `allDay` nu e un comutator separat pe
 * care userul îl poate contrazice: se citește din faptul că a scris o oră sau
 * nu. Două surse de adevăr pentru aceeași informație se desincronizează
 * întotdeauna. Fără dată nu există scadență, oricâtă oră ar fi scrisă.
 */
export function fromInputs(date: string, time: string): { dueAt: string | null; allDay: boolean } {
  if (!date) return { dueAt: null, allDay: true }
  const [y, m, d] = date.split('-').map(Number)
  const [hh, mm] = time ? time.split(':').map(Number) : [0, 0]
  // Constructorul cu componente separate creează data în fusul local — exact ce
  // vrem. `new Date('2026-08-24')` ar fi interpretat UTC.
  return { dueAt: new Date(y, m - 1, d, hh, mm, 0, 0).toISOString(), allDay: !time }
}

/** Cât înainte de scadență sună mementoul. */
export type ReminderKind = 'none' | 'due' | 'm30' | 'd1'

/**
 * Regula din brainstorming: o sarcină **cu oră** sună implicit la scadență; una
 * **de zi întreagă** nu sună singură (ar suna la miezul nopții) — intră în
 * rezumatul de dimineață, care e o treabă separată, a serverului.
 */
export function defaultReminder(allDay: boolean): ReminderKind {
  return allDay ? 'none' : 'due'
}

export function reminderAt(dueAt: string | null, kind: ReminderKind): string | null {
  if (!dueAt || kind === 'none') return null
  const t = new Date(dueAt).getTime()
  if (kind === 'due') return new Date(t).toISOString()
  if (kind === 'm30') return new Date(t - 30 * 60_000).toISOString()
  return new Date(t - 24 * 60 * 60_000).toISOString()
}

/**
 * Scadența mutată dintr-un jeton (foaia de tichet de pe telefon), ca patch.
 *
 * Mementoul își păstrează decalajul față de scadență — „cu 30 de minute
 * înainte" rămâne „cu 30 de minute înainte" și după mutare. Excepția e
 * schimbarea de formă (cu oră ↔ toată ziua): acolo decalajul vechi nu mai
 * înseamnă ce însemna (un memento „la scadență" pe o zi întreagă ar suna la
 * miezul nopții), deci se ia implicitul formei noi, ca la o scadență nouă.
 *
 * Fără dată pleacă și recurența: o repetare fără zi de pornire e o stare din
 * care interfața nu mai poate ieși — aceeași regulă ca `rruleOut` din
 * `IssueForm`. Cu dată, `rrule` lipsește din patch: nu s-a atins.
 *
 * O serie de mementouri (`pingEvery`) se mută întreagă: primul ping își ține
 * distanța față de capăt, ca la `moveDue`. Fără oră nu mai e o fereastră, deci
 * seria cade (`pingEvery: null`), iar mementoul ia implicitul formei noi.
 */
export function reschedule(
  prev: { dueAt: string | null; allDay: boolean; remindAt: string | null; pingEvery?: number | null },
  next: { dueAt: string | null; allDay: boolean },
): { dueAt: string | null; allDay: boolean; remindAt: string | null; rrule?: null; pingEvery?: null } {
  const series = !!prev.pingEvery && !!prev.dueAt && !!prev.remindAt && !prev.allDay
  if (!next.dueAt) return { dueAt: null, allDay: true, remindAt: null, rrule: null, ...(series ? { pingEvery: null } : {}) }
  if (series && !next.allDay) {
    const lead = Date.parse(prev.dueAt!) - Date.parse(prev.remindAt!)
    return { dueAt: next.dueAt, allDay: false, remindAt: new Date(Date.parse(next.dueAt) - lead).toISOString() }
  }
  if (series) return { dueAt: next.dueAt, allDay: next.allDay, remindAt: reminderAt(next.dueAt, defaultReminder(next.allDay)), pingEvery: null }
  const kind = prev.dueAt && prev.allDay === next.allDay
    ? reminderKindOf(prev.dueAt, prev.remindAt)
    : defaultReminder(next.allDay)
  return { dueAt: next.dueAt, allDay: next.allDay, remindAt: reminderAt(next.dueAt, kind) }
}

/** Inversul: din ce e salvat, ce opțiune e bifată în formular. */
export function reminderKindOf(dueAt: string | null, remindAt: string | null): ReminderKind {
  if (!dueAt || !remindAt) return 'none'
  const delta = new Date(dueAt).getTime() - new Date(remindAt).getTime()
  if (delta === 0) return 'due'
  if (delta === 30 * 60_000) return 'm30'
  if (delta === 24 * 60 * 60_000) return 'd1'
  return 'due'
}

// ── Data în forma zz/ll/aaaa ────────────────────────────────────────────────
// Un `<input type="date">` nativ își afișează data în formatul BROWSERULUI, iar
// acela nu se poate impune: nici `lang`, nici CSS, nici un atribut nu-l schimbă.
// Un browser în engleză arată `mm/dd/yyyy`, ceea ce pentru o dată românească e
// ambiguu până la periculos — 03/04 e 3 aprilie sau 4 martie?
//
// De asta data se ARATĂ în cuvintele noastre („Azi", „Lun 20 oct", `zz/ll/aaaa`),
// iar calendarul nativ doar o alege (`aaaa-ll-zz`, neutru). Conversia stă aici.

/** ISO → `zz/ll/aaaa`, în ziua locală. */
export function toDisplayDate(iso: string): string {
  const d = new Date(iso)
  return `${pad(d.getDate())}/${pad(d.getMonth() + 1)}/${d.getFullYear()}`
}

/**
 * `zz/ll/aaaa` → `aaaa-ll-zz` (forma pe care o consumă `fromInputs`), sau null
 * dacă data nu e completă ori nu există în calendar.
 *
 * Acceptă și `-` sau `.` ca separator: cine lipește o dată de altundeva n-are de
 * ce să fie refuzat pentru un caracter. Afișarea rămâne mereu cu `/`.
 *
 * Validarea e prin dus-întors, nu prin comparat numere: `new Date(2026, 1, 31)`
 * nu aruncă, se mută liniștit pe 3 martie. Verificăm că ziua ieșită e ziua
 * cerută — altfel „31/02/2026" ar fi acceptat ca o dată care nu există.
 */
export function fromDisplayDate(text: string): string | null {
  const m = /^(\d{2})[/.-](\d{2})[/.-](\d{4})$/.exec(text.trim())
  if (!m) return null
  const [, dd, mm, yyyy] = m
  const day = Number(dd), month = Number(mm), year = Number(yyyy)
  if (month < 1 || month > 12 || day < 1 || day > 31) return null
  const d = new Date(year, month - 1, day)
  if (d.getDate() !== day || d.getMonth() !== month - 1 || d.getFullYear() !== year) return null
  return `${yyyy}-${mm}-${dd}`
}

/**
 * `zz/ll` — aceeași ordine, fără an. Pentru coloanele înguste (ora unei sarcini
 * restante, capul unei zile din „Next 7 days"), unde anul e mereu cel curent și
 * ar fi doar zgomot repetat pe fiecare rând.
 */
export function toShortDate(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d
  return `${pad(x.getDate())}/${pad(x.getMonth() + 1)}`
}

const MON_SHORT = ['ian', 'feb', 'mar', 'apr', 'mai', 'iun', 'iul', 'aug', 'sep', 'oct', 'noi', 'dec']
/** „11 oct" — ziua ratată din coada unui rând: se citește, nu se decodează. */
export function toDayMonth(d: Date | string): string {
  const x = typeof d === 'string' ? new Date(d) : d
  return `${x.getDate()} ${MON_SHORT[x.getMonth()]}`
}

/**
 * Cât de restantă e o sarcină, pe rândul din „Restanțe": „ieri", „acum 3 zile",
 * iar după o săptămână data. Una de azi, cu ora trecută, își arată ora.
 */
export function lateLabel(iso: string, now: Date): string {
  const days = -dayOffset(iso, now)
  if (days <= 0) return toTimeInput(iso)
  if (days === 1) return 'ieri'
  return days <= 7 ? `acum ${days} zile` : dueChipDay(iso, now)
}

/**
 * Ziua din jetonul de scadență al modului proiecte (`DueChip`): „Azi",
 * „Mâine", „Ieri", altfel „20 oct" — aceleași cuvinte ca listele inteligente.
 * Înainte jetonul scria „16/10", iar omul n-a recunoscut în el o dată
 * (2026-10-16). Anul doar când nu e cel curent; complet, în `title`.
 */
export function dueChipDay(iso: string, now: Date): string {
  const off = dayOffset(iso, now)
  if (off === 0) return 'Azi'
  if (off === 1) return 'Mâine'
  if (off === -1) return 'Ieri'
  const d = new Date(iso)
  return d.getFullYear() === now.getFullYear() ? toDayMonth(d) : `${toDayMonth(d)} ${d.getFullYear()}`
}

const WD_SHORT = ['Dum', 'Lun', 'Mar', 'Mie', 'Joi', 'Vin', 'Sâm']
/**
 * Butonul de zi din panoul datei (`DuePanel`), pentru `aaaa-ll-zz`: „Azi",
 * „Mâine", „Ieri" cu ziua calendaristică dedesubt („vin 17 oct" — ca să se
 * vadă că „Azi" e chiar azi), altfel „Lun 20 oct" (anul doar când nu e cel
 * curent), fără `sub`.
 */
export function pickDayLabel(date: string, now: Date): { day: string; sub: string } {
  const [y, m, d] = date.split('-').map(Number)
  const at = new Date(y, m - 1, d)
  const off = dayOffset(at.toISOString(), now)
  const wd = WD_SHORT[at.getDay()]
  const dm = toDayMonth(at)
  const year = at.getFullYear() === now.getFullYear() ? '' : ` ${at.getFullYear()}`
  const rel = off === 0 ? 'Azi' : off === 1 ? 'Mâine' : off === -1 ? 'Ieri' : ''
  return rel ? { day: rel, sub: `${wd.toLowerCase()} ${dm}${year}` } : { day: `${wd} ${dm}${year}`, sub: '' }
}

/**
 * Valoarea unui `<input type="date">` (`aaaa-ll-zz`), validată prin dus-întors
 * (o zi care nu există în calendar e `null`), ca `fromTimeText` pentru oră.
 */
export function fromInputDate(value: string): string | null {
  return fromDisplayDate(displayFromInputDate(value))
}

/**
 * Subtitlul listei „7 zile": „Următoarele 7 zile · 15–21 oct", sau
 * „… · 28 oct – 3 noi" peste o graniță de lună. Zilele sunt cele din
 * `buildSmartLists` (+1..+7), deci intervalul spune exact ce e pe ecran.
 */
export function weekCrumb(now: Date): string {
  const today = startOfLocalDay(now)
  const a = addDays(today, WEEK_FIRST_OFFSET)
  const b = addDays(today, WEEK_LAST_OFFSET)
  const range = a.getMonth() === b.getMonth()
    ? `${a.getDate()}–${toDayMonth(b)}`
    : `${toDayMonth(a)} – ${toDayMonth(b)}`
  return `Următoarele 7 zile · ${range}`
}

/** `aaaa-ll-zz` (valoarea unui input nativ de dată) → `zz/ll/aaaa`. */
export function displayFromInputDate(value: string): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value)
  return m ? `${m[3]}/${m[2]}/${m[1]}` : ''
}

// ── Ora în forma hh:mm, 24 de ore ───────────────────────────────────────────
// Același motiv ca la dată: un `<input type="time">` nativ afișează 12 sau 24 de
// ore după locale-ul browserului. „3:30 PM" într-o interfață românească e la fel
// de nelalocul lui ca „08/24/2026", și încape mai greu.

/**
 * `hh:mm` → aceeași valoare normalizată, sau null dacă nu e o oră.
 *
 * `24:00` e respins: o zi are orele 0–23, iar „24:00" ar fi de fapt ziua
 * următoare — exact confuzia pe care nu vrem s-o salvăm.
 */
export function fromTimeText(text: string): string | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim())
  if (!m) return null
  const h = Number(m[1]), min = Number(m[2])
  if (h > 23 || min > 59) return null
  return `${pad(h)}:${pad(min)}`
}

/**
 * Ordinea rândurilor unei zile, dintr-o listă deja în ordinea `compareDue`:
 * urgentele sus, apoi cele cu oră, la coadă cele FĂRĂ oră.
 */
export function orderDay(issues: Issue[]): Issue[] {
  const rest = issues.filter((i) => !i.urgent)
  return [...issues.filter((i) => i.urgent), ...rest.filter((i) => hasTime(i)), ...rest.filter((i) => !hasTime(i))]
}
