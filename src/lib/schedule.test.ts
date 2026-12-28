import { describe, expect, it } from 'vitest'
import {
  NO_SCHEDULE, dueChipDay, lateLabel, buildSmartLists, compareDue, dayOffset, defaultReminder, fromInputs, isOverdue,
  reminderAt, reminderKindOf, reschedule, smartListRange, startOfLocalDay, weekCrumb, toDateInput, toTimeInput,
  toDisplayDate, fromDisplayDate, displayFromInputDate, fromTimeText, pickDayLabel, fromInputDate,
} from './schedule'
import type { Issue } from './types'

// Luni, 24 august 2026, 08:40 local.
const NOW = new Date(2026, 7, 24, 8, 40)

/** Scadență în ziua locală `off`, la ora dată. Fără oră = toată ziua. */
function at(off: number, h?: number, m = 0): { dueAt: string; allDay: boolean } {
  const d = new Date(2026, 7, 24 + off, h ?? 0, m, 0, 0)
  return { dueAt: d.toISOString(), allDay: h === undefined }
}

function task(id: string, patch: Partial<Issue> = {}): Issue {
  return {
    id, projectId: 'p', title: id, desc: '', theme: '', wave: 1, deps: [], done: false,
    selectors: [], scenarios: [], assigneeId: null, createdBy: null, createdAt: '2026-01-01T00:00:00.000Z', urgent: false,
    ...NO_SCHEDULE, ...patch,
  }
}

describe('dayOffset', () => {
  it('numără zile locale, nu intervale de 24h', () => {
    expect(dayOffset(at(0, 23, 59).dueAt, NOW)).toBe(0)
    expect(dayOffset(at(1, 0, 1).dueAt, NOW)).toBe(1)
    expect(dayOffset(at(-1, 12).dueAt, NOW)).toBe(-1)
    expect(dayOffset(at(7).dueAt, NOW)).toBe(7)
  })

  it('trecerea la ora de vară nu deplasează ziua', () => {
    // În România ceasul se dă înainte în ultima duminică din martie: 29.03.2026.
    const beforeDst = new Date(2026, 2, 28, 12, 0)
    const afterDst = new Date(2026, 2, 30, 12, 0).toISOString()
    expect(dayOffset(afterDst, beforeDst)).toBe(2)
  })
})

describe('isOverdue', () => {
  it('o sarcină cu oră e restantă abia după ora ei', () => {
    expect(isOverdue(task('a', at(0, 8)), NOW)).toBe(true)
    expect(isOverdue(task('b', at(0, 9)), NOW)).toBe(false)
  })

  it('o sarcină de zi întreagă NU e restantă în ziua ei', () => {
    // Miezul nopții a trecut, dar ziua e în curs — altfel ar fi restantă de la 00:00.
    expect(isOverdue(task('c', at(0)), NOW)).toBe(false)
    expect(isOverdue(task('d', at(-1)), NOW)).toBe(true)
  })

  it('bifată sau fără scadență nu poate fi restantă', () => {
    expect(isOverdue(task('e', { ...at(-3, 9), done: true }), NOW)).toBe(false)
    expect(isOverdue(task('f'), NOW)).toBe(false)
  })
})

describe('buildSmartLists', () => {
  const issues = [
    task('late-1', at(-2, 12)),
    task('late-2', at(-1)),
    task('today-allday', at(0)),
    task('today-14', at(0, 14)),
    task('today-16', at(0, 16, 30)),
    task('today-done', { ...at(0, 9), done: true }),
    task('tmr', at(1, 9)),
    task('day6', at(6, 10)),
    task('day7', at(7, 23, 30)),
    task('day8-outside', at(8)),
    task('no-due'),
  ]
  const L = buildSmartLists(issues, NOW)

  it('restanțele stau NUMAI în overdue', () => {
    expect(L.overdue.map((i) => i.id)).toEqual(['late-1', 'late-2'])
    expect(L.today.map((i) => i.id)).not.toContain('late-1')
    expect(L.week.flatMap((d) => d.issues.map((i) => i.id))).not.toContain('late-1')
  })

  it('cele cu oră, cronologic, înaintea celor fără oră', () => {
    expect(L.today.map((i) => i.id)).toEqual(['today-14', 'today-16', 'today-allday'])
  })

  it('„7 zile" începe de mâine (+1) și se închide la ziua +7, inclusiv', () => {
    expect(L.week).toHaveLength(7)
    expect(L.week.map((d) => d.offset)).toEqual([1, 2, 3, 4, 5, 6, 7])
    expect(L.week[0].date).toEqual(new Date(2026, 7, 25))
    expect(L.week[0].issues.map((i) => i.id)).toEqual(['tmr'])
    expect(L.week[5].issues.map((i) => i.id)).toEqual(['day6'])
    expect(L.week[6].issues.map((i) => i.id)).toEqual(['day7'])
    expect(L.week.flatMap((d) => d.issues.map((i) => i.id))).not.toContain('day8-outside')
  })

  it('azi NU e în „7 zile" — stă numai în „Azi"', () => {
    const week = L.week.flatMap((d) => d.issues.map((i) => i.id))
    for (const id of ['today-allday', 'today-14', 'today-16', 'today-done']) expect(week).not.toContain(id)
  })

  it('bifatele de azi sunt separate, nu în today', () => {
    expect(L.doneToday.map((i) => i.id)).toEqual(['today-done'])
    expect(L.today.map((i) => i.id)).not.toContain('today-done')
  })

  it('un tichet fără scadență nu apare nicăieri', () => {
    const all = [...L.overdue, ...L.doneToday, ...L.week.flatMap((d) => d.issues)]
    expect(all.map((i) => i.id)).not.toContain('no-due')
  })
})

describe('compareDue', () => {
  it('ziua bate regula „fără oră întâi" — o restanță veche cu oră rămâne prima', () => {
    const older = task('older', at(-3, 12))
    const newerAllDay = task('newer', at(-1))
    expect([newerAllDay, older].sort(compareDue).map((i) => i.id)).toEqual(['older', 'newer'])
  })

  it('la aceeași scadență, urgentul urcă', () => {
    const a = task('a', at(0, 14))
    const b = task('b', { ...at(0, 14), urgent: true })
    expect([a, b].sort(compareDue).map((i) => i.id)).toEqual(['b', 'a'])
  })

  it('o zi: urgentele (cu oră cronologic, apoi fără oră), apoi cele cu oră, apoi cele fără oră', () => {
    const day = [
      task('zi-a', at(0)),
      task('t16', at(0, 16)),
      task('u-zi', { ...at(0), urgent: true }),
      task('t09', at(0, 9)),
      task('u14', { ...at(0, 14), urgent: true }),
      task('zi-b', at(0)),
      task('u08', { ...at(0, 8), urgent: true }),
    ]
    expect(day.sort(compareDue).map((i) => i.id))
      .toEqual(['u08', 'u14', 'u-zi', 't09', 't16', 'zi-a', 'zi-b'])
  })

  it('restanțe pe mai multe zile: urgentele sus, apoi cea mai veche întâi în fiecare nivel', () => {
    const late = [
      task('ieri-zi', at(-1)),
      task('ieri-u', { ...at(-1, 10), urgent: true }),
      task('acum3-t', at(-3, 12)),
      task('acum2-u', { ...at(-2), urgent: true }),
    ]
    expect(late.sort(compareDue).map((i) => i.id)).toEqual(['acum2-u', 'ieri-u', 'acum3-t', 'ieri-zi'])
  })

  it('buildSmartLists aplică ordinea în fiecare zi din „7 zile"', () => {
    const L = buildSmartLists([
      task('m-zi', at(1)), task('m10', at(1, 10)), task('m-u', { ...at(1), urgent: true }),
    ], NOW)
    expect(L.week[0].issues.map((i) => i.id)).toEqual(['m-u', 'm10', 'm-zi'])
  })
})

describe('smartListRange', () => {
  it('cere până la sfârșitul zilei +7 (exclusiv începutul zilei +8) și bifatele doar de azi', () => {
    const r = smartListRange(NOW)
    expect(r.to).toBe(new Date(2026, 8, 1).toISOString())
    expect(r.doneFrom).toBe(startOfLocalDay(NOW).toISOString())
  })
})

describe('weekCrumb', () => {
  it('în aceeași lună: „15–21 oct"', () => {
    expect(weekCrumb(new Date(2026, 9, 14, 10))).toBe('Următoarele 7 zile · 15–21 oct')
  })
  it('peste o graniță de lună, luna la ambele capete', () => {
    expect(weekCrumb(new Date(2026, 9, 27, 23, 50))).toBe('Următoarele 7 zile · 28 oct – 3 noi')
  })
})

describe('inputurile native', () => {
  it('fac dus-întors fără să piardă ziua locală', () => {
    const { dueAt, allDay } = fromInputs('2026-08-24', '14:30')
    expect(allDay).toBe(false)
    expect(toDateInput(dueAt!)).toBe('2026-08-24')
    expect(toTimeInput(dueAt!)).toBe('14:30')
  })

  it('ora goală înseamnă toată ziua, la 00:00 local', () => {
    const { dueAt, allDay } = fromInputs('2026-08-24', '')
    expect(allDay).toBe(true)
    expect(new Date(dueAt!).getHours()).toBe(0)
    expect(toDateInput(dueAt!)).toBe('2026-08-24')
  })

  it('fără dată nu există scadență, oricâtă oră ar fi scrisă', () => {
    expect(fromInputs('', '14:30')).toEqual({ dueAt: null, allDay: true })
  })
})

describe('memento', () => {
  it('cu oră sună la scadență, de zi întreagă nu sună singur', () => {
    expect(defaultReminder(false)).toBe('due')
    expect(defaultReminder(true)).toBe('none')
  })

  it('offset-urile fac dus-întors', () => {
    const { dueAt } = fromInputs('2026-08-25', '09:00')
    for (const kind of ['due', 'm30', 'd1'] as const) {
      expect(reminderKindOf(dueAt, reminderAt(dueAt, kind))).toBe(kind)
    }
    expect(reminderAt(dueAt, 'none')).toBeNull()
    expect(reminderKindOf(dueAt, null)).toBe('none')
  })

  it('fără scadență nu există memento', () => {
    expect(reminderAt(null, 'due')).toBeNull()
  })
})

describe('data în forma zz/ll/aaaa', () => {
  it('dus-întors', () => {
    const iso = new Date(2026, 7, 24, 15, 0).toISOString()
    expect(toDisplayDate(iso)).toBe('24/08/2026')
    expect(fromDisplayDate('24/08/2026')).toBe('2026-08-24')
    expect(displayFromInputDate('2026-08-24')).toBe('24/08/2026')
  })

  it('o dată incompletă nu e o dată', () => {
    for (const bad of ['', '24', '24/08', '24/08/20', 'zz/ll/aaaa', '2026/08/24']) {
      expect(fromDisplayDate(bad)).toBeNull()
    }
  })

  it('respinge datele care nu există în calendar', () => {
    // Aici greșește o verificare naivă: JS mută 31 februarie pe 3 martie fără să
    // se plângă, deci „acceptat" ar însemna „salvat cu altă zi".
    expect(fromDisplayDate('31/02/2026')).toBeNull()
    expect(fromDisplayDate('32/01/2026')).toBeNull()
    expect(fromDisplayDate('01/13/2026')).toBeNull()
    // 2028 e bisect, 2026 nu.
    expect(fromDisplayDate('29/02/2026')).toBeNull()
    expect(fromDisplayDate('29/02/2028')).toBe('2028-02-29')
  })

  it('acceptă și cratime sau puncte la lipit, dar afișează cu bare', () => {
    expect(fromDisplayDate('24-08-2026')).toBe('2026-08-24')
    expect(fromDisplayDate('24.08.2026')).toBe('2026-08-24')
  })
})

describe('ora în forma hh:mm', () => {
  it('validează 24 de ore, nu 12', () => {
    expect(fromTimeText('15:30')).toBe('15:30')
    expect(fromTimeText('9:05')).toBe('09:05')
    expect(fromTimeText('00:00')).toBe('00:00')
    expect(fromTimeText('23:59')).toBe('23:59')
  })

  it('respinge orele care nu există', () => {
    // 24:00 ar fi ziua următoare — nu-l salvăm ca oră a zilei curente.
    for (const bad of ['24:00', '25:00', '12:60', '', '15', '15:3', 'hh:mm']) {
      expect(fromTimeText(bad)).toBeNull()
    }
  })
})

describe('reschedule', () => {
  const T10 = new Date(2026, 9, 4, 10, 0).toISOString()
  const T12 = new Date(2026, 9, 6, 12, 0).toISOString()
  const DAY = new Date(2026, 9, 6).toISOString()
  it('mementoul își păstrează decalajul', () => {
    const prev = { dueAt: T10, allDay: false, remindAt: new Date(new Date(T10).getTime() - 30 * 60_000).toISOString() }
    expect(reschedule(prev, { dueAt: T12, allDay: false })).toEqual({
      dueAt: T12, allDay: false, remindAt: new Date(new Date(T12).getTime() - 30 * 60_000).toISOString(),
    })
  })
  it('fără memento rămâne fără memento', () => {
    expect(reschedule({ dueAt: T10, allDay: false, remindAt: null }, { dueAt: T12, allDay: false }).remindAt).toBeNull()
  })
  it('o serie de mementouri se mută întreagă: primul ping își ține distanța față de capăt', () => {
    const prev = { dueAt: T10, allDay: false, remindAt: new Date(new Date(T10).getTime() - 60 * 60_000).toISOString(), pingEvery: 15 }
    expect(reschedule(prev, { dueAt: T12, allDay: false })).toEqual({
      dueAt: T12, allDay: false, remindAt: new Date(new Date(T12).getTime() - 60 * 60_000).toISOString(),
    })
  })
  it('o serie mutată pe toată ziua sau fără dată cade', () => {
    const prev = { dueAt: T10, allDay: false, remindAt: new Date(new Date(T10).getTime() - 60 * 60_000).toISOString(), pingEvery: 15 }
    expect(reschedule(prev, { dueAt: DAY, allDay: true })).toEqual({ dueAt: DAY, allDay: true, remindAt: null, pingEvery: null })
    expect(reschedule(prev, { dueAt: null, allDay: true })).toEqual({ dueAt: null, allDay: true, remindAt: null, rrule: null, pingEvery: null })
  })
  it('schimbarea formei ia implicitul formei noi', () => {
    expect(reschedule({ dueAt: T10, allDay: false, remindAt: T10 }, { dueAt: DAY, allDay: true }).remindAt).toBeNull()
    expect(reschedule({ dueAt: DAY, allDay: true, remindAt: null }, { dueAt: T12, allDay: false }).remindAt).toBe(T12)
  })
  it('o scadență nouă ia implicitul', () => {
    expect(reschedule({ dueAt: null, allDay: true, remindAt: null }, { dueAt: T12, allDay: false }).remindAt).toBe(T12)
  })
  it('fără dată pleacă și recurența; cu dată, recurența nu e în patch', () => {
    expect(reschedule({ dueAt: T10, allDay: false, remindAt: T10 }, { dueAt: null, allDay: true })).toEqual({ dueAt: null, allDay: true, remindAt: null, rrule: null })
    expect('rrule' in reschedule({ dueAt: T10, allDay: false, remindAt: T10 }, { dueAt: T12, allDay: false })).toBe(false)
  })
})

describe('lateLabel', () => {
  const now = new Date(2026, 11, 28, 12, 0)
  const at = (d: number, h = 0) => lateLabel(new Date(2026, 11, d, h, 0).toISOString(), now)
  it('ora pentru azi, apoi ieri, zilele, iar după o săptămână data', () => {
    expect([at(28, 9), at(27), at(25), at(21), at(20)]).toEqual(['09:00', 'ieri', 'acum 3 zile', 'acum 7 zile', '20 dec'])
  })
})

describe('dueChipDay', () => {
  const now = new Date(2026, 9, 16, 22, 59)
  it('azi, mâine, ieri, altfel ziua și luna; anul doar dacă e altul', () => {
    expect(dueChipDay(new Date(2026, 9, 16, 0, 0).toISOString(), now)).toBe('Azi')
    expect(dueChipDay(new Date(2026, 9, 17, 9, 0).toISOString(), now)).toBe('Mâine')
    expect(dueChipDay(new Date(2026, 9, 15, 9, 0).toISOString(), now)).toBe('Ieri')
    expect(dueChipDay(new Date(2026, 9, 20, 9, 0).toISOString(), now)).toBe('20 oct')
    expect(dueChipDay(new Date(2027, 0, 3, 9, 0).toISOString(), now)).toBe('3 ian 2027')
  })
})

// Sarcini fixate (docs/superpowers/specs/2026-10-17-sarcini-fixate-design.md).
describe('buildSmartLists — fixate (fixarea doar ordonează, ca Pin din TickTick)', () => {
  const pin = (iso: string) => ({ pinnedAt: iso })
  const ids = (xs: { id: string }[]) => xs.map((i) => i.id)

  it('o fixată fără scadență nu intră nicăieri (stă doar în proiectul ei)', () => {
    const L = buildSmartLists([
      task('ANAF', pin('2026-08-24T05:00:00.000Z')),
      task('AZI', at(0, 9)),
    ], NOW)
    expect(L.pinned).toEqual([])
    expect(L.weekPinned).toEqual([])
    expect(ids(L.today)).toEqual(['AZI'])
  })

  it('restanța și azi fixate urcă în „Fixate" din „Azi"; ziua din „7 zile" în „Fixate" din „7 zile"', () => {
    const L = buildSmartLists([
      task('VECHE', { ...at(-3), ...pin('2026-08-24T05:00:00.000Z') }),
      task('AZI', { ...at(0, 10), ...pin('2026-08-24T05:01:00.000Z') }),
      task('JOI', { ...at(3, 9), ...pin('2026-08-24T05:02:00.000Z') }),
      task('ALTA', at(0, 9)),
    ], NOW)
    expect(ids(L.pinned)).toEqual(['AZI', 'VECHE'])
    expect(ids(L.weekPinned)).toEqual(['JOI'])
  })

  it('apartenența și numerele sunt exact cele fără fixare (grupul zilei le scoate doar la afișare)', () => {
    const items = [
      task('VECHE', { ...at(-3), ...pin('2026-08-24T05:00:00.000Z') }),
      task('AZI', { ...at(0, 10), ...pin('2026-08-24T05:01:00.000Z') }),
      task('JOI', { ...at(3, 9), ...pin('2026-08-24T05:02:00.000Z') }),
      task('ALTA', at(0, 9)),
    ]
    const L = buildSmartLists(items, NOW)
    const U = buildSmartLists(items.map((i) => ({ ...i, pinnedAt: null })), NOW)
    expect(ids(L.overdue)).toEqual(ids(U.overdue))
    expect(ids(L.today)).toEqual(ids(U.today))
    expect(L.week.map((d) => ids(d.issues))).toEqual(U.week.map((d) => ids(d.issues)))
  })

  it('mutată pe mâine, o fixată iese din „Azi" și urcă în „7 zile"', () => {
    const L = buildSmartLists([task('P', { ...at(1, 9), ...pin('2026-08-24T05:00:00.000Z') })], NOW)
    expect(L.pinned).toEqual([])
    expect(L.today).toEqual([])
    expect(ids(L.weekPinned)).toEqual(['P'])
  })

  it('ordinea între fixate: cea fixată ultima e prima, la egalitate după ID', () => {
    const t = '2026-08-24T05:00:00.000Z'
    const L = buildSmartLists([
      task('B', { ...at(0), ...pin(t) }), task('A', { ...at(0), ...pin(t) }), task('C', { ...at(-1), ...pin('2026-08-24T06:00:00.000Z') }),
    ], NOW)
    expect(ids(L.pinned)).toEqual(['C', 'A', 'B'])
  })

  it('bifată iese din „Fixate"; cu scadență azi cade în „Terminate azi"', () => {
    const L = buildSmartLists([
      task('GATA', { ...at(0, 9), done: true, ...pin('2026-08-24T05:00:00.000Z') }),
      task('GATA-FARA', { done: true, ...pin('2026-08-24T05:00:00.000Z') }),
    ], NOW)
    expect(L.pinned).toEqual([])
    expect(ids(L.doneToday)).toEqual(['GATA'])
  })

  it('fixarea NU bate rutina adormită: ascunsă până sună, ca oricare', () => {
    const L = buildSmartLists([
      task('RUT', { projectId: 'rut', ...at(0, 18), remindAt: at(0, 18).dueAt, ...pin('2026-08-24T05:00:00.000Z') }),
    ], NOW, new Set(['rut']))
    expect(L.pinned).toEqual([])
    expect(L.today).toEqual([])
  })
})

describe('butonul de zi din panoul datei', () => {
  // Sâmbătă, 17 octombrie 2026.
  const now = new Date(2026, 9, 17, 9, 0)
  it('Azi / Mâine / Ieri, cu ziua calendaristică dedesubt', () => {
    expect(pickDayLabel('2026-10-17', now)).toEqual({ day: 'Azi', sub: 'sâm 17 oct' })
    expect(pickDayLabel('2026-10-18', now)).toEqual({ day: 'Mâine', sub: 'dum 18 oct' })
    expect(pickDayLabel('2026-10-16', now)).toEqual({ day: 'Ieri', sub: 'vin 16 oct' })
  })
  it('altfel ziua săptămânii și data, anul doar când nu e cel curent', () => {
    expect(pickDayLabel('2026-10-20', now)).toEqual({ day: 'Mar 20 oct', sub: '' })
    expect(pickDayLabel('2027-01-04', now)).toEqual({ day: 'Lun 4 ian 2027', sub: '' })
  })
  it('valoarea calendarului nativ se validează', () => {
    expect(fromInputDate('2026-10-20')).toBe('2026-10-20')
    expect(fromInputDate('2026-02-31')).toBeNull()
    expect(fromInputDate('')).toBeNull()
    expect(fromInputDate('20/10/2026')).toBeNull()
  })
})
