// Datele din .export/ → D1 + R2, apoi verificare câmp cu câmp.
//   node scripts/import-d1.mjs [--remote]   baza locală, sau cea reală
// Refuză o bază care are deja proiecte: nu suprascrie nimic.
import fs from 'node:fs'
import { openEnv } from './d1-env.mjs'
import { plan, PK } from './import-plan.mjs'

const { env, dispose } = await openEnv()
let bad = 0
/** Câte 6 deodată. */
const each = async (list, fn) => { const q = [...list]; await Promise.all(Array.from({ length: 6 }, async () => { for (let x; (x = q.pop());) await fn(x) })) }
try {
  const { tables } = plan()
  const busy = await env.DB.prepare('SELECT count(*) AS n FROM projects').first()
  if (busy.n) console.log(`baza are deja ${busy.n} proiecte: doar verific`)
  else {
    for (const [t, rows] of Object.entries(tables)) {
      const stmts = rows.map((r) => {
        const k = Object.keys(r)
        return env.DB.prepare(`INSERT INTO ${t} (${k.join(',')}) VALUES (${k.map(() => '?').join(',')})`).bind(...Object.values(r))
      })
      for (let i = 0; i < stmts.length; i += 100) await env.DB.batch(stmts.slice(i, i + 100))
    }
    await each(tables.attachments, (a) => env.FILES.put(a.path, fs.readFileSync(`.export/files/attachments/${a.path}`), { httpMetadata: { contentType: a.content_type } }))
  }
  for (const [t, want] of Object.entries(tables)) {
    const { results } = await env.DB.prepare(`SELECT * FROM ${t}`).all()
    const key = (r) => PK[t].map((k) => r[k]).join('|')
    const got = new Map(results.map((r) => [key(r), r]))
    let diff = 0
    for (const w of want) {
      const g = got.get(key(w))
      for (const [k, v] of Object.entries(w)) if (!g || g[k] !== v) { diff++; if (diff < 4) console.log(`  DIFERIT ${t} ${key(w)} ${k}`) }
    }
    const extra = results.length - want.length
    if (diff || extra) bad++
    console.log(`${diff || extra ? 'EROARE' : 'ok'} ${t}: ${results.length}/${want.length}`)
  }
  let files = 0
  await each(tables.attachments, async (a) => {
    const o = await env.FILES.get(a.path)
    const local = fs.readFileSync(`.export/files/attachments/${a.path}`)
    if (o && Buffer.from(await o.arrayBuffer()).equals(local)) files++
  })
  console.log(`${files === tables.attachments.length ? 'ok' : 'EROARE'} fișiere: ${files}/${tables.attachments.length}`)
  if (files !== tables.attachments.length) bad++
} finally { await dispose() }
process.exitCode = bad ? 1 : 0
