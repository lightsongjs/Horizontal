import type { Assignee, InboxRow } from '../lib/types'
import { Icon } from './Icon'

/** Semnele de lângă titlu, comune „Listei” și listelor de zi (`design/things`). */

/** Are descriere. */
export function NoteMark() {
  return <span className="t-mark t-note" title="Are descriere"><Icon name="note" size={14} label="Are descriere" /></span>
}

/** Cine ți-a scris și încă n-ai citit. */
export function FromMark({ name }: { name: string }) {
  return <span className="row-from" title={`Necitit, de la ${name}`} aria-label={`Necitit, de la ${name}`}>{name.slice(0, 2).toUpperCase()}</span>
}

/** Numele celui care a scris ultimul pe un tichet necitit, sau null. */
export function freshFrom(fresh: InboxRow[], people: Assignee[], id: string): string | null {
  const row = fresh.find((r) => r.issueId === id)
  if (!row) return null
  return people.find((a) => !!a.userId && a.userId === row.lastForeignAuthor)?.name ?? '?'
}
