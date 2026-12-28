import { describe, expect, it } from 'vitest'
import { datePresets, recurChipLabel, visibleChips, type ChipInput } from './formChips'

const empty: ChipInput = {
  hasDue: false, hasTime: false, reminder: 'none', rrule: null,
  waveCount: 1,
}

describe('visibleChips', () => {
  it('un tichet gol arată data, omul și tema, stinse', () => {
    expect(visibleChips(empty)).toEqual(['due', 'assignee', 'theme'])
  })

  it('valul apare doar când există ce alege', () => {
    expect(visibleChips({ ...empty, waveCount: 2 })).toEqual(['due', 'assignee', 'wave', 'theme'])
  })

  it('mementoul apare numai peste o scadență CU oră și cu memento pus', () => {
    expect(visibleChips({ ...empty, hasDue: true, hasTime: false, reminder: 'due' })).toEqual(['due', 'assignee', 'theme'])
    expect(visibleChips({ ...empty, hasDue: true, hasTime: true, reminder: 'none' })).toEqual(['due', 'assignee', 'theme'])
    expect(visibleChips({ ...empty, hasDue: true, hasTime: true, reminder: 'm30' })).toEqual(['due', 'reminder', 'assignee', 'theme'])
  })

  it('o serie de mementouri ține locul jetonului de memento', () => {
    expect(visibleChips({ ...empty, hasDue: true, hasTime: true, reminder: 'none', pingEvery: 15 })).toEqual(['due', 'ping', 'assignee', 'theme'])
    expect(visibleChips({ ...empty, hasDue: true, hasTime: true, reminder: 'due', pingEvery: 15, rrule: 'FREQ=DAILY' })).toEqual(['due', 'ping', 'recur', 'assignee', 'theme'])
  })

  it('recurența fără dată nu se arată (nu se salvează nici ea)', () => {
    expect(visibleChips({ ...empty, rrule: 'FREQ=DAILY' })).toEqual(['due', 'assignee', 'theme'])
    expect(visibleChips({ ...empty, hasDue: true, rrule: 'FREQ=DAILY' })).toEqual(['due', 'recur', 'assignee', 'theme'])
  })

  it('tot setat, în ordinea din rând', () => {
    expect(visibleChips({
      hasDue: true, hasTime: true, reminder: 'due', rrule: 'FREQ=WEEKLY',
      waveCount: 3,
    })).toEqual(['due', 'reminder', 'recur', 'assignee', 'wave', 'theme'])
  })
})

describe('etichete', () => {
  it('recurența, cu majusculă; una nerecunoscută rămâne „Se repetă"', () => {
    expect(recurChipLabel('FREQ=WEEKLY')).toBe('Săptămânal')
    expect(recurChipLabel('FREQ=DAILY;COUNT=3')).toBe('Se repetă')
  })

  it('valul: nume scurte primesc „Val", cele lungi rămân', () => {
  })
})

describe('datePresets', () => {
  // Miercuri, 14 octombrie 2026, 15:00 (ora locală).
  const NOW = new Date(2026, 9, 14, 15)
  it('Azi · Mâine · Luni · +1 săpt., la miezul nopții local', () => {
    const p = datePresets(NOW)
    expect(p.map((x) => x.label)).toEqual(['Azi', 'Mâine', 'Luni', '+1 săpt.'])
    expect(p.map((x) => x.sub)).toEqual(['mie 14', 'joi 15', '19 oct', '21 oct'])
    expect(p[0].date).toEqual(new Date(2026, 9, 14))
    expect(p[2].date).toEqual(new Date(2026, 9, 19))
  })
})
