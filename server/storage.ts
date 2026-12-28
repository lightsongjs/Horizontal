// /storage/v1 — fișierele din R2, sub aceleași căi ca în Supabase:
// `<proiect>/<tichet>/<id>`. Linkurile semnate țin cât cere clientul (max 7 zile).
import { batch, json, rowsOf, type Env, type Row, type Who } from './core'
import { hmac, identify, same } from './auth'

const BUCKET = 'attachments'
const MAX_TTL = 7 * 86_400
const err = (status: number, error: string, message: string) => json({ statusCode: String(status), error, message }, status === 409 ? 400 : status)

/** Căile din listă pe care omul le poate citi (sau scrie). */
async function allowed(env: Env, who: Who, paths: string[], write: boolean): Promise<Set<string>> {
  if (who.all) return new Set(paths)
  const IN = 'IN (SELECT value FROM json_each(?1))'
  const list = JSON.stringify(paths)
  const [files, folders, trash] = await batch(env.DB, [
    env.DB.prepare(`SELECT a.path,a.project_id,i.wave FROM attachments a JOIN issues i ON i.id=a.issue_id WHERE a.path ${IN}`).bind(list),
    env.DB.prepare(`SELECT id,project_id,wave FROM issues WHERE id ${IN}`).bind(JSON.stringify(paths.map((p) => p.split('/')[1] ?? ''))),
    env.DB.prepare(`SELECT p.value AS path,t.project_id,json_extract(t.issue,'$.wave') AS wave FROM issues_trash t, json_each(t.paths) p WHERE p.value ${IN}`).bind(list),
  ])
  const may = (pid: string) => { const m = who.members.get(pid); return !!m && (!write || m.role === 'write') }
  const notesOk = (r: Row | undefined) => !r || r.wave !== 0 || !!who.members.get(r.project_id)?.notes
  return new Set(paths.filter((p) => {
    const [pid, issueId] = p.split('/')
    const row = files.find((x) => x.path === p)
    // Un fișier cu rând își urmează tichetul (poate fi mutat în alt proiect).
    if (row) return notesOk(row) && (may(row.project_id) || may(pid))
    return may(pid) && trash.filter((x) => x.path === p).every(notesOk) && notesOk(folders.find((x) => x.id === issueId))
  }))
}

const signature = (env: Env, path: string, exp: number) => hmac(env.JWT_SECRET, `file|${path}|${exp}`)
async function signed(env: Env, path: string, ttl: unknown): Promise<string> {
  const exp = Math.floor(Date.now() / 1000) + Math.min(Math.max(1, Math.floor(Number(ttl)) || 3600), MAX_TTL)
  return `/object/sign/${BUCKET}/${path.split('/').map(encodeURIComponent).join('/')}?token=${exp}.${await signature(env, path, exp)}`
}

/** Tipuri care se pot arăta direct; restul stau în cutie de nisip. */
const INLINE = /^(image\/(?!svg)|video\/|audio\/|application\/pdf$)/i
async function serve(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  const [exp, sig] = (url.searchParams.get('token') ?? '').split('.')
  if (!sig || !(Number(exp) * 1000 > Date.now()) || !same(await signature(env, path, Number(exp)), sig)) return err(400, 'InvalidJWT', 'link expirat sau invalid')
  const obj = await env.FILES.get(path, { range: req.headers, onlyIf: req.headers })
  if (!obj) return err(404, 'not_found', 'Object not found')
  const type = obj.httpMetadata?.contentType || 'application/octet-stream'
  const h = new Headers({
    'Content-Type': type, ETag: obj.httpEtag, 'Accept-Ranges': 'bytes',
    'Cache-Control': 'private, max-age=31536000, immutable', 'X-Content-Type-Options': 'nosniff',
  })
  // Fișierele stau pe adresa aplicației: un HTML sau SVG urcat n-are voie să ruleze cu sesiunea omului.
  if (!INLINE.test(type)) h.set('Content-Security-Policy', "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:")
  let name = url.searchParams.get('download')
  // supabase-js codează numele de două ori.
  try { name = name && decodeURIComponent(name) } catch { /* un nume cu % rămâne cum a venit */ }
  if (name !== null) h.set('Content-Disposition', `attachment; filename*=UTF-8''${encodeURIComponent(name || path.split('/').pop()!)}`)
  if (!('body' in obj)) return new Response(null, { status: 304, headers: h })
  const r = obj.range as { offset?: number; length?: number; suffix?: number } | undefined
  if (r && req.headers.has('Range')) {
    const start = r.suffix !== undefined ? Math.max(0, obj.size - r.suffix) : r.offset ?? 0
    const length = r.suffix !== undefined ? obj.size - start : Math.min(r.length ?? obj.size, obj.size - start)
    h.set('Content-Range', `bytes ${start}-${start + length - 1}/${obj.size}`)
    h.set('Content-Length', String(length))
    return new Response(obj.body as ReadableStream, { status: 206, headers: h })
  }
  h.set('Content-Length', String(obj.size))
  return new Response(obj.body as ReadableStream, { headers: h })
}

async function upload(req: Request, env: Env, who: Who, key: string): Promise<Response> {
  if (!/^[^/]+\/[^/]+\/[^/]+$/.test(key)) return err(400, 'InvalidKey', 'cale invalidă')
  if (!(await allowed(env, who, [key], true)).has(key)) return err(403, 'Unauthorized', 'new row violates row-level security policy')
  let type = req.headers.get('Content-Type') ?? 'application/octet-stream'
  let data: ArrayBuffer
  if (type.startsWith('multipart/form-data')) {
    // supabase-js trimite fișierul într-un câmp fără nume.
    const values = [...(await req.formData()).values()] as unknown[]
    const file = values.find((v): v is Blob => typeof v !== 'string')
    if (!file) return err(400, 'InvalidRequest', 'fișier lipsă')
    type = file.type || 'application/octet-stream'
    data = await file.arrayBuffer()
  } else data = await req.arrayBuffer()
  // Fără suprascriere: un obiect urcat e imuabil.
  const put = await env.FILES.put(key, data, { onlyIf: { etagDoesNotMatch: '*' }, httpMetadata: { contentType: type } })
  return put ? json({ Id: key, Key: `${BUCKET}/${key}` }) : err(409, 'Duplicate', 'The resource already exists')
}

export async function storage(req: Request, env: Env, path: string, url: URL): Promise<Response> {
  const m = /^object\/(sign\/)?attachments(?:\/(.+))?$/.exec(path)
  if (!m) return err(404, 'not_found', 'not found')
  const forSign = !!m[1]
  let key = ''
  try { key = (m[2] ?? '').split('/').map(decodeURIComponent).join('/') } catch { return err(400, 'InvalidKey', 'cale invalidă') }
  if (forSign && key && req.method === 'GET') return serve(req, env, key, url)

  const who = await identify(req, env)
  const readJson = async () => ((await req.json().catch(() => null)) ?? {}) as Row
  const strings = (v: unknown) => (Array.isArray(v) ? v : []).slice(0, 1000).map(String)
  if (forSign && req.method === 'POST') {
    const b = await readJson()
    if (key) {
      return (await allowed(env, who, [key], false)).has(key)
        ? json({ signedURL: await signed(env, key, b.expiresIn) }) : err(404, 'not_found', 'Object not found')
    }
    const paths = strings(b.paths)
    const ok = await allowed(env, who, paths, false)
    return json(await Promise.all(paths.map(async (p) => ok.has(p)
      ? { path: p, signedURL: await signed(env, p, b.expiresIn), error: null }
      : { path: p, signedURL: null, error: 'Either the object does not exist or you do not have access to it' })))
  }
  if (!forSign && key && req.method === 'POST') return upload(req, env, who, key)
  if (!forSign && req.method === 'DELETE') {
    const ok = [...await allowed(env, who, key ? [key] : strings((await readJson()).prefixes), true)]
    if (ok.length) await env.FILES.delete(ok)
    return json(ok.map((name) => ({ name, bucket_id: BUCKET })))
  }
  return err(405, 'method', 'method not allowed')
}

/** Coșul expirat (30 de zile) și fișierele puse la șters. */
export async function purge(env: Env): Promise<{ removed: number }> {
  const before = new Date(Date.now() - 30 * 86_400_000).toISOString()
  await batch(env.DB, [
    env.DB.prepare('INSERT INTO storage_purge (path) SELECT p.value FROM issues_trash t, json_each(t.paths) p WHERE t.deleted_at<?1 ON CONFLICT DO NOTHING').bind(before),
    env.DB.prepare('DELETE FROM issues_trash WHERE deleted_at<?1').bind(before),
  ])
  const paths = (await rowsOf(env.DB.prepare('SELECT path FROM storage_purge LIMIT 1000'))).map((r) => r.path as string)
  if (paths.length) {
    await env.FILES.delete(paths)
    await rowsOf(env.DB.prepare('DELETE FROM storage_purge WHERE path IN (SELECT value FROM json_each(?1))').bind(JSON.stringify(paths)))
  }
  return { removed: paths.length }
}
