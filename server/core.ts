// Bazele serverului: mediul, erorile cu coduri Postgres (clientul le citește:
// 23505, 42501, HZM..), contextul cererii și constructorul de interogări.

export interface Env {
  DB: D1Database
  FILES: R2Bucket
  JWT_SECRET: string
  SUPABASE_SERVICE_ROLE_KEY: string
  SUPABASE_URL: string
  REMINDER_ACTION_SECRET?: string
  VAPID_PUBLIC_KEY?: string
  VAPID_PRIVATE_KEY?: string
  VAPID_SUBJECT?: string
}

export class ApiError extends Error {
  constructor(public code: string, message: string, public status = 400) { super(message) }
}
export const denied = (msg = 'new row violates row-level security policy') => new ApiError('42501', msg, 403)

/** Traduce o eroare SQLite în codul Postgres pe care îl așteaptă clienții. */
export function dbError(e: unknown): ApiError {
  if (e instanceof ApiError) return e
  const m = e instanceof Error ? e.message : String(e)
  if (/malformed JSON/i.test(m)) return denied() // aserțiunea din `assertSql`
  if (/UNIQUE constraint|PRIMARY KEY constraint/i.test(m)) return new ApiError('23505', 'duplicate key value violates unique constraint', 409)
  if (/FOREIGN KEY constraint/i.test(m)) return new ApiError('23503', 'violates foreign key constraint', 409)
  if (/NOT NULL constraint/i.test(m)) return new ApiError('23502', 'null value violates not-null constraint')
  if (/CHECK constraint/i.test(m)) return new ApiError('23514', 'violates check constraint')
  console.error('eroare de bază:', m)
  return new ApiError('XX000', 'internal database error', 500)
}

export interface Member { role: 'read' | 'write'; notes: boolean }
/** Cine face cererea. `all` = vede tot: cheia de serviciu sau un admin. */
export interface Who {
  service: boolean
  uid: string | null
  email: string | null
  admin: boolean
  all: boolean
  members: Map<string, Member>
}
export const SERVICE: Who = { service: true, uid: null, email: null, admin: false, all: true, members: new Map() }

/** Parametrii unei singure instrucțiuni. `?1` e mereu userul cererii. */
export class Q {
  args: unknown[]
  constructor(public who: Who) { this.args = [who.uid] }
  add(v: unknown): string { this.args.push(v); return `?${this.args.length}` }
  stmt(db: D1Database, sql: string): D1PreparedStatement {
    // D1 refuză parametrii în plus: `?1` lipsește când regula nu depinde de om (admin).
    const used = Math.max(0, ...[...sql.matchAll(/\?(\d+)/g)].map((m) => Number(m[1])))
    return used ? db.prepare(sql).bind(...this.args.slice(0, used)) : db.prepare(sql)
  }
}

export type Row = Record<string, any>
export const nowIso = () => new Date().toISOString()
export const json = (body: unknown, status = 200, headers: Record<string, string> = {}) =>
  new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json', 'Cache-Control': 'no-store', ...headers } })

/** O instrucțiune care PICĂ (și dă înapoi tot batch-ul) când `bad` e adevărat. */
export const assertSql = (bad: string) => `SELECT CASE WHEN ${bad} THEN json('hz-denied') ELSE 1 END AS ok`

export async function rowsOf(s: D1PreparedStatement): Promise<Row[]> {
  try { return (await s.all<Row>()).results } catch (e) { throw dbError(e) }
}
export async function batch(db: D1Database, s: D1PreparedStatement[]): Promise<Row[][]> {
  if (!s.length) return []
  try { return (await db.batch<Row>(s)).map((r) => r.results ?? []) } catch (e) { throw dbError(e) }
}
