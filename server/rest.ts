// /rest/v1 — submulțimea din PostgREST pe care o folosesc web-ul, Android-ul și
// API-ul de tichete. Ce nu e aici răspunde cu eroare, nu cu un rezultat greșit.
import { ApiError, assertSql, batch, denied, json, Q, rowsOf, type Env, type Row, type Who } from './core'
import { colType, fromDb, rowToDb, table, toDb, type Policy, type Table } from './schema'
import { applyRules, HOT, trashStatements } from './issues'
import { RPC } from './rpc'

const MAX_ROWS = 10_000
const RESERVED = new Set(['select', 'order', 'limit', 'offset', 'on_conflict', 'columns'])

/** Taie la virgule, dar nu în paranteze sau ghilimele. */
export function splitTop(s: string): string[] {
  const out: string[] = []
  let depth = 0, quoted = false, cur = ''
  for (let i = 0; i < s.length; i++) {
    const ch = s[i]
    if (quoted) {
      cur += ch
      if (ch === '\\') cur += s[++i] ?? ''
      else if (ch === '"') quoted = false
      continue
    }
    if (ch === '"') quoted = true
    else if (ch === '(') depth++
    else if (ch === ')') depth--
    if (ch === ',' && depth === 0) { out.push(cur); cur = '' } else cur += ch
  }
  if (depth !== 0 || quoted) throw new ApiError('PGRST100', 'failed to parse filter')
  if (cur !== '' || out.length) out.push(cur)
  return out
}
const unquote = (s: string) => s.length > 1 && s.startsWith('"') && s.endsWith('"') ? s.slice(1, -1).replace(/\\(.)/g, '$1') : s
const inner = (s: string) => {
  if (!s.startsWith('(') || !s.endsWith(')')) throw new ApiError('PGRST100', 'failed to parse filter')
  return s.slice(1, -1)
}
const CMP: Record<string, string> = { eq: '=', neq: '<>', gt: '>', gte: '>=', lt: '<', lte: '<=' }

/** `op.valoare` pe o coloană → SQL. */
function condition(t: Table, col: string, expr: string, q: Q): string {
  const type = colType(t, col)
  if (expr.startsWith('not.')) return `(NOT ${condition(t, col, expr.slice(4), q)})`
  const dot = expr.indexOf('.')
  const op = dot < 0 ? expr : expr.slice(0, dot)
  const raw = dot < 0 ? '' : expr.slice(dot + 1)
  const c = `t.${col}`
  if (Object.hasOwn(CMP, op)) return `(${c}${CMP[op]}${q.add(toDb(type, raw))})`
  if (op === 'is' && raw === 'null') return `(${c} IS NULL)`
  if (op === 'is' && (raw === 'true' || raw === 'false')) return `(${c} IS ${raw === 'true' ? 1 : 0})`
  if (op === 'in') {
    const list = splitTop(inner(raw)).map((v) => toDb(type, unquote(v)))
    return `(${c} IN (SELECT value FROM json_each(${q.add(JSON.stringify(list))})))`
  }
  if (op === 'ilike' && type === 'text') {
    // D1 refuză tiparele LIKE peste 50 de octeți. Fără wildcard e o egalitate,
    // care n-are limita asta; NOCASE = aceleași majuscule ca LIKE (doar ASCII).
    if (!/[*%_]/.test(raw.replace(/\\./gs, ''))) return `(${c} = ${q.add(raw.replace(/\\(.)/gs, '$1'))} COLLATE NOCASE)`
    const pattern = raw.replace(/\\.|\*/gs, (m) => m === '*' ? '%' : m === '\\*' ? '*' : m)
    return `(${c} LIKE ${q.add(pattern)} ESCAPE '\\')`
  }
  throw new ApiError('PGRST100', `unsupported filter: ${op}`)
}
function logic(t: Table, kind: 'and' | 'or', body: string, q: Q): string {
  const parts = splitTop(inner(body)).map((p) => {
    const m = /^(not\.)?(and|or)(\(.*\))$/s.exec(p)
    if (m) return `(${m[1] ? 'NOT ' : ''}${logic(t, m[2] as 'and' | 'or', m[3], q)})`
    const dot = p.indexOf('.')
    if (dot < 0) throw new ApiError('PGRST100', 'failed to parse logic tree')
    const expr = p.slice(dot + 1)
    // Într-un arbore, valoarea poate fi între ghilimele: `due_at.eq."…"`.
    const v = /^((?:not\.)?[a-z]+\.)(".*")$/s.exec(expr)
    return condition(t, p.slice(0, dot), v ? v[1] + unquote(v[2]) : expr, q)
  })
  if (!parts.length) throw new ApiError('PGRST100', 'empty logic tree')
  return `(${parts.join(kind === 'and' ? ' AND ' : ' OR ')})`
}
function filters(t: Table, params: URLSearchParams, q: Q): string[] {
  const out: string[] = []
  for (const [k, v] of params) {
    if (RESERVED.has(k)) continue
    if (k === 'or' || k === 'and') out.push(logic(t, k, v, q))
    else if (k === 'not.or' || k === 'not.and') out.push(`(NOT ${logic(t, k.slice(4) as 'and' | 'or', v, q)})`)
    else out.push(condition(t, k, v, q))
  }
  return out
}
const where = (parts: string[]) => `WHERE ${parts.join(' AND ')}`
const current = (p: Policy, q: Q) => p((c) => `t.${c}`, q)
const pick = (r: Row, cols: string[]): Row => Object.fromEntries(cols.map((c) => [c, r[c] ?? null]))

interface Select { cols: string[]; embeds: { name: string; cols: string[] }[] }
function parseSelect(t: Table, s: string | null): Select {
  const sel: Select = { cols: [], embeds: [] }
  for (const p of splitTop((s || '*').replace(/\s+/g, ''))) {
    const m = /^([a-z_]+)\((.*)\)$/.exec(p)
    if (m) {
      // Singura legătură cerută de clienți: proiectul unui tichet.
      if (m[1] !== 'projects' || !t.cols.project_id) throw new ApiError('PGRST200', `no relationship '${m[1]}'`)
      sel.embeds.push({ name: m[1], cols: parseSelect(table(m[1]), m[2]).cols })
    } else if (p === '*') sel.cols.push(...Object.keys(t.cols))
    else { colType(t, p); sel.cols.push(p) }
  }
  return sel
}
async function shape(env: Env, who: Who, t: Table, sel: Select, rows: Row[]): Promise<Row[]> {
  const extra = new Map<string, Map<string, Row>>()
  for (const e of sel.embeds) {
    const pt = table(e.name)
    const q = new Q(who)
    const ids = q.add(JSON.stringify([...new Set(rows.map((r) => r.project_id))]))
    const found = await rowsOf(q.stmt(env.DB, `SELECT * FROM projects t WHERE t.id IN (SELECT value FROM json_each(${ids})) AND ${current(pt.read, q)}`))
    extra.set(e.name, new Map(found.map((r) => [r.id, pick(fromDb(pt, r), e.cols)])))
  }
  return rows.map((r) => {
    const o = pick(fromDb(t, r), sel.cols)
    for (const e of sel.embeds) o[e.name] = extra.get(e.name)!.get(r.project_id) ?? null
    return o
  })
}

function orderBy(t: Table, s: string | null): string {
  if (!s) return ''
  const parts = splitTop(s).map((p) => {
    const [col, ...mods] = p.split('.')
    const type = colType(t, col)
    const desc = mods.includes('desc')
    // Ca în Postgres: null-urile la coadă crescător, în față descrescător.
    const last = mods.includes('nullslast') || (!mods.includes('nullsfirst') && !desc)
    return `t.${col}${type === 'text' && col !== 'id' ? ' COLLATE NOCASE' : ''} ${desc ? 'DESC' : 'ASC'} NULLS ${last ? 'LAST' : 'FIRST'}`
  })
  return `ORDER BY ${parts.join(', ')}`
}
function natural(v: string | null, dflt: number): number {
  if (v === null) return dflt
  if (!/^\d{1,9}$/.test(v)) throw new ApiError('PGRST100', 'invalid limit/offset')
  return Number(v)
}
async function readBody(req: Request): Promise<unknown> {
  const s = await req.text()
  if (!s) return null
  try { return JSON.parse(s) } catch { throw new ApiError('PGRST102', 'invalid JSON body') }
}

export async function rest(req: Request, env: Env, who: Who, path: string, url: URL): Promise<Response> {
  if (path.startsWith('rpc/')) {
    const name = path.slice(4)
    if (!Object.hasOwn(RPC, name)) throw new ApiError('PGRST202', 'Could not find the function', 404)
    if (req.method !== 'POST') throw new ApiError('PGRST101', 'method not allowed', 405)
    const r = await RPC[name](env, who, ((await readBody(req)) ?? {}) as Row)
    return r === undefined ? new Response(null, { status: 204 }) : json(r)
  }
  const t = table(path)
  const p = url.searchParams
  const prefer = req.headers.get('Prefer') ?? ''
  const sel = parseSelect(t, p.get('select'))
  const single = (req.headers.get('Accept') ?? '').includes('vnd.pgrst.object')
  const reply = async (rows: Row[], status: number, headers: Record<string, string> = {}) => {
    const out = await shape(env, who, t, sel, rows)
    if (!single) return json(out, status, headers)
    if (out.length !== 1) throw new ApiError('PGRST116', 'JSON object requested, multiple (or no) rows returned', 406)
    return json(out[0], status, headers)
  }

  if (req.method === 'GET') {
    const q = new Q(who)
    const src = t.from ? t.from(q) : t.name
    const w = where([...filters(t, p, q), current(t.read, q)])
    const total = prefer.includes('count=exact') ? (await rowsOf(q.stmt(env.DB, `SELECT count(*) AS n FROM ${src} t ${w}`)))[0].n as number : null
    const offset = natural(p.get('offset'), 0)
    const limit = Math.min(natural(p.get('limit'), MAX_ROWS), MAX_ROWS)
    const rows = await rowsOf(q.stmt(env.DB, `SELECT t.* FROM ${src} t ${w} ${orderBy(t, p.get('order'))} LIMIT ${limit} OFFSET ${offset}`))
    return reply(rows, 200, { 'Content-Range': `${rows.length ? `${offset}-${offset + rows.length - 1}` : '*'}/${total ?? '*'}` })
  }
  if (t.from) throw new ApiError('42501', 'permission denied for view', 403)
  const done = (rows: Row[], status: number) => prefer.includes('return=representation')
    ? reply(rows, status) : new Response(null, { status: status === 201 ? 201 : 204 })

  if (req.method === 'POST') return done(await insert(env, who, t, await readBody(req), prefer, p.get('on_conflict')), 201)

  // O scriere fără filtru ar atinge tot tabelul; niciun client nu face asta.
  if (![...p.keys()].some((k) => !RESERVED.has(k))) throw new ApiError('21000', 'UPDATE/DELETE requires a filter')
  if (req.method === 'PATCH') return done(await update(env, who, t, await readBody(req), p), 200)
  if (req.method === 'DELETE') {
    const q = new Q(who)
    const w = where([...filters(t, p, q), current(t.del, q)])
    if (t.name === 'issues') {
      const rows = await rowsOf(q.stmt(env.DB, `SELECT t.* FROM issues t ${w}`))
      await batch(env.DB, await trashStatements(env, who, rows.map((r) => r.id)))
      return done(rows, 200)
    }
    return done(await rowsOf(q.stmt(env.DB, `DELETE FROM ${t.name} AS t ${w} RETURNING *`)), 200)
  }
  throw new ApiError('PGRST101', 'method not allowed', 405)
}

async function insert(env: Env, who: Who, t: Table, data: unknown, prefer: string, conflictCols: string | null): Promise<Row[]> {
  const list = (Array.isArray(data) ? data : [data]) as Row[]
  if (!list.length) return []
  if (list.some((r) => !r || typeof r !== 'object' || Array.isArray(r))) throw new ApiError('PGRST102', 'invalid body')
  const rows = list.map((r) => rowToDb(t, { ...t.defaults?.(who), ...r }))
  const cols = [...new Set(rows.flatMap((r) => Object.keys(r)))]
  const payload = JSON.stringify(rows)
  const field = (c: string) => `json_extract(j.value,'$.${c}')`
  const stmts: D1PreparedStatement[] = []
  if (!who.service) {
    const q = new Q(who)
    const j = q.add(payload)
    stmts.push(q.stmt(env.DB, assertSql(`EXISTS(SELECT 1 FROM json_each(${j}) j WHERE (${t.insert(field, q)}) IS NOT 1)`)))
  }

  let conflict = ''
  const merge = prefer.includes('resolution=merge-duplicates')
  if (merge || prefer.includes('resolution=ignore-duplicates')) {
    const keys = (conflictCols ?? '').split(',').filter(Boolean)
    if (!keys.length) throw new ApiError('PGRST100', 'on_conflict required')
    keys.forEach((k) => colType(t, k))
    const sets = cols.filter((c) => !keys.includes(c) && c !== 'id')
    if (merge && !who.service) {
      // Un rând existent al altcuiva nu se suprascrie pe tăcute.
      const q = new Q(who)
      const j = q.add(payload)
      stmts.push(q.stmt(env.DB, assertSql(`EXISTS(SELECT 1 FROM json_each(${j}) j JOIN ${t.name} t ON ${keys.map((k) => `t.${k}=${field(k)}`).join(' AND ')} WHERE (${current(t.update, q)}) IS NOT 1)`)))
    }
    conflict = `ON CONFLICT(${keys.join(',')}) DO ${merge && sets.length ? `UPDATE SET ${sets.map((c) => `${c}=excluded.${c}`).join(',')}` : 'NOTHING'}`
  }
  stmts.push(env.DB.prepare(`INSERT INTO ${t.name} (${cols.join(',')}) SELECT ${cols.map(field).join(',')} FROM json_each(?1) j WHERE true ${conflict} RETURNING *`).bind(payload))
  return (await batch(env.DB, stmts)).at(-1)!
}

async function update(env: Env, who: Who, t: Table, data: unknown, p: URLSearchParams): Promise<Row[]> {
  if (!data || typeof data !== 'object' || Array.isArray(data)) throw new ApiError('PGRST102', 'invalid body')
  const patch = rowToDb(t, data as Row)
  if (t.editable && !who.service && Object.keys(patch).some((c) => !t.editable!.includes(c))) throw denied(`permission denied for table ${t.name}`)
  if (t.name === 'issue_events' && !who.service) patch.edited_at = new Date().toISOString()

  const guard = (q: Q) => where([...filters(t, p, q), current(t.update, q)])
  const read = () => { const q = new Q(who); return rowsOf(q.stmt(env.DB, `SELECT t.* FROM ${t.name} t ${guard(q)}`)) }
  if (!Object.keys(patch).length) return read()
  const stmts: D1PreparedStatement[] = []
  if (!who.service) {
    // WITH CHECK: aceeași regulă, judecată pe rândul de după schimbare.
    const q = new Q(who)
    const w = guard(q)
    const next = t.update((c) => (Object.hasOwn(patch, c) ? q.add(patch[c]) : `t.${c}`), q)
    stmts.push(q.stmt(env.DB, assertSql(`EXISTS(SELECT 1 FROM ${t.name} t ${w} AND (${next}) IS NOT 1)`)))
  }
  const write = (set: Row, extra?: (q: Q) => string) => {
    const q = new Q(who)
    const s = Object.keys(set).map((c) => `${c}=${q.add(set[c])}`).join(',')
    return q.stmt(env.DB, `UPDATE ${t.name} AS t SET ${s} ${guard(q)}${extra ? ` AND ${extra(q)}` : ''} RETURNING *`)
  }
  if (t.name === 'issues' && HOT.some((c) => Object.hasOwn(patch, c))) {
    const rows = await read()
    if (!rows.length) return []
    const checks = stmts.length
    for (const r of rows) {
      const set = applyRules(r, patch, Date.now())
      // Rândul nu s-a mișcat între citire și scriere: altfel o bifă dublă ar sări de două ori.
      stmts.push(write(Object.keys(set).length ? set : { id: r.id }, (q) =>
        `t.id=${q.add(r.id)} AND t.done IS ${q.add(r.done)} AND t.due_at IS ${q.add(r.due_at)} AND t.remind_at IS ${q.add(r.remind_at)}`))
    }
    return (await batch(env.DB, stmts)).slice(checks).flat()
  }
  stmts.push(write(patch))
  return (await batch(env.DB, stmts)).at(-1)!
}
