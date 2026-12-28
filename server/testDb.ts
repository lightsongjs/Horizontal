// D1 și R2 în memorie, peste SQLite-ul din Node — doar pentru teste.
import { readFileSync } from 'node:fs'
import type { Env } from './core'

const { DatabaseSync } = (process as any).getBuiltinModule('node:sqlite')
export function testEnv(): Env & { sql: any } {
  const sql = new DatabaseSync(':memory:')
  sql.exec('PRAGMA foreign_keys=ON')
  sql.exec(readFileSync(new URL('../migrations/0001_init.sql', import.meta.url), 'utf8'))
  const run = (s: string, args: any[]) => {
    if (args.length > 100) throw new Error('D1: peste 100 de parametri')
    for (const m of s.matchAll(/LIKE \?(\d+)/g)) {
      if (new TextEncoder().encode(String(args[Number(m[1]) - 1])).length > 50) throw new Error('D1: LIKE or GLOB pattern too complex')
    }
    const st = sql.prepare(s)
    const max = Math.max(0, ...[...s.matchAll(/\?(\d+)/g)].map((m) => Number(m[1]))) || (s.match(/\?/g) ?? []).length
    if (args.length !== max) throw new Error(`Wrong number of parameter bindings: ${args.length} vs ${max}: ${s}`)
    return { results: st.all(...args).map((r: any) => ({ ...r })) }
  }
  const prepare = (s: string, args: any[] = []): any => ({ s, args, bind: (...a: any[]) => prepare(s, a), all: async () => run(s, args) })
  const DB: any = {
    prepare: (s: string) => prepare(s),
    batch: async (list: any[]) => {
      sql.exec('BEGIN')
      try { const r = list.map((x) => run(x.s, x.args)); sql.exec('COMMIT'); return r } catch (e) { sql.exec('ROLLBACK'); throw e }
    },
  }
  const files = new Map<string, { data: Uint8Array; type: string }>()
  const FILES: any = {
    put: async (k: string, d: ArrayBuffer, o: any) => files.has(k) ? null : (files.set(k, { data: new Uint8Array(d), type: o.httpMetadata.contentType }), {}),
    get: async (k: string) => { const f = files.get(k); return f ? { body: new Blob([f.data as BlobPart]).stream(), size: f.data.length, httpEtag: '"x"', httpMetadata: { contentType: f.type } } : null },
    delete: async (k: string[]) => { for (const x of [k].flat()) files.delete(x) },
  }
  return { DB, FILES, sql, JWT_SECRET: 'test-jwt', SUPABASE_SERVICE_ROLE_KEY: 'test-service', SUPABASE_URL: 'https://app.test', REMINDER_ACTION_SECRET: 'test-action', VAPID_PUBLIC_KEY: 'x', VAPID_PRIVATE_KEY: 'x', VAPID_SUBJECT: 'https://app.test' }
}
