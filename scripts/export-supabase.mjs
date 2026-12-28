// Copie completă a bazei Supabase în .export/ — DOAR citire.
// node scripts/export-supabase.mjs db | files
import fs from 'node:fs'
import path from 'node:path'
import pg from 'pg'
import { createClient } from '@supabase/supabase-js'
import { config } from 'dotenv'
config({ quiet: true })
const OUT = '.export'
// tokenurile Google nu se scriu pe disc
const SKIP = new Set(['calendar_tokens'])

async function db() {
  const c = new pg.Client({
    host: process.env.PG_HOST, port: Number(process.env.PG_PORT), database: process.env.PG_DATABASE,
    user: process.env.PG_USER, password: process.env.PG_PASSWORD,
    ssl: { rejectUnauthorized: false }, connectionTimeoutMillis: 15000, statement_timeout: 40000,
  })
  await c.connect()
  await c.query('begin transaction isolation level repeatable read read only')
  const { rows } = await c.query("select tablename t from pg_tables where schemaname='public' order by 1")
  const dump = {}
  for (const { t } of rows) {
    if (SKIP.has(t)) { console.log(t, 'SKIPPED'); continue }
    // to_jsonb în text: păstrează exact momentele și numerele
    const r = await c.query(`select to_jsonb(x)::text j from public.${pg.escapeIdentifier(t)} x`)
    dump[t] = r.rows.map((x) => JSON.parse(x.j))
    console.log(t, dump[t].length)
  }
  dump._users = (await c.query('select id, email, created_at, raw_app_meta_data->>\'role\' as role from auth.users')).rows
  dump._objects = (await c.query("select bucket_id, name, (metadata->>'size')::bigint::text size from storage.objects")).rows
  await c.query('rollback'); await c.end()
  fs.writeFileSync(`${OUT}/db.json`, JSON.stringify(dump))
  console.log('users', dump._users.length, 'objects', dump._objects.length,
    'MB', (dump._objects.reduce((s, o) => s + Number(o.size ?? 0), 0) / 1e6).toFixed(1))
}

async function files() {
  const s = createClient(process.env.VITE_SUPABASE_URL, process.env.VITE_SUPABASE_SERVICE_ROLE_KEY,
    { auth: { autoRefreshToken: false, persistSession: false } })
  const todo = []
  async function walk(bucket, dir) {
    for (let offset = 0; ; offset += 1000) {
      const { data, error } = await s.storage.from(bucket).list(dir, { limit: 1000, offset })
      if (error) throw error
      await Promise.all(data.map((o) => {
        const p = dir ? `${dir}/${o.name}` : o.name
        return o.id ? void todo.push({ bucket, p, size: o.metadata?.size }) : walk(bucket, p)
      }))
      if (data.length < 1000) break
    }
  }
  const { data: buckets, error } = await s.storage.listBuckets()
  if (error) throw error
  for (const b of buckets) await walk(b.id, '')
  let ok = 0, had = 0; const bad = []
  await Promise.all(Array.from({ length: 6 }, async () => {
    for (let o; (o = todo.pop()); ) {
      const f = path.join(OUT, 'files', o.bucket, o.p)
      if (fs.existsSync(f) && fs.statSync(f).size === o.size) { had++; continue }
      const { data, error } = await s.storage.from(o.bucket).download(o.p)
      if (error) { bad.push(o.p); continue }
      const buf = Buffer.from(await data.arrayBuffer())
      if (o.size != null && buf.length !== o.size) { bad.push(o.p); continue }
      fs.mkdirSync(path.dirname(f), { recursive: true }); fs.writeFileSync(f, buf); ok++
    }
  }))
  console.log('buckets', buckets.map((b) => b.id).join(), 'downloaded', ok, 'already', had, 'failed', bad.length)
  if (bad.length) process.exitCode = 1
}
await { db, files }[process.argv[2]]()
