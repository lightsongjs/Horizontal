// Saltul unei recurențe, pe ora României. Workerul rulează în UTC, iar motorul
// din src/lib/recurrence.ts socotește cu ora LOCALĂ a mașinii — deci îi dăm
// ceasul din perete al Bucureștiului ca și cum ar fi local și traducem înapoi.
import { nextOccurrence } from '../src/lib/recurrence'
import { APP_TZ, localToUtc } from '../functions/api/_api-lib'

const fmt = new Intl.DateTimeFormat('en-US', {
  timeZone: APP_TZ, hourCycle: 'h23', year: 'numeric', month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit',
})
function wall(iso: string | number): Date {
  const p = fmt.formatToParts(new Date(iso))
  const g = (t: string) => Number(p.find((x) => x.type === t)?.value)
  return new Date(g('year'), g('month') - 1, g('day'), g('hour'), g('minute'))
}
export function nextInBucharest(rrule: string | null, dueAt: string | null, nowMs: number): string | null {
  if (!rrule || !dueAt) return null
  const r = nextOccurrence(rrule, wall(nowMs), wall(dueAt).toISOString())
  if (!r) return null
  const d = new Date(r)
  return localToUtc(d.getFullYear(), d.getMonth() + 1, d.getDate(), d.getHours(), d.getMinutes()).toISOString()
}
