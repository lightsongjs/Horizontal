// Clientul REAL (supabase-js + supabaseRepository) peste serverul nou, cu SQLite
// în memorie. Ce trece aici vorbește la fel cum vorbește aplicația.
import { beforeEach, describe, expect, it, vi } from 'vitest'
import { createClient, type SupabaseClient } from '@supabase/supabase-js'
import { handle } from './index'
import { hashPassword, unb64u, b64u } from './auth'
import { testEnv } from './testDb'
import { purge } from './storage'
import { rollSeries, sendReminders, reminderAction } from './reminders'
import { mintToken } from '../supabase/functions/_shared/reminderToken.ts'
import { encrypt, vapidHeader } from './webpush'
import { nextInBucharest } from './time'
import { FIXTURES } from '../src/lib/recurrence.fixtures'

const h = vi.hoisted(() => ({ client: null as any }))
vi.mock('../src/lib/supabase', () => ({ requireSupabase: () => h.client, get supabase() { return h.client } }))
import { createSupabaseRepository } from '../src/data/supabaseRepository'
import { deleteAttachment, listAttachments, signedDownloadUrl, signedUrls, uploadAttachment, resetUrlCache } from '../src/data/attachments'

const PASS = 'parola-de-test'
let hash = ''
let env: ReturnType<typeof testEnv>
const go = (url: string, init?: RequestInit) => handle(new Request(url, init), env)
function client(key = 'anon'): SupabaseClient {
  return createClient('https://app.test', key, { global: { fetch: ((i: any, n: any) => go(String(i), n)) as typeof fetch }, auth: { persistSession: false, autoRefreshToken: false } })
}
async function login(name: string) {
  const c = client()
  const { error } = await c.auth.signInWithPassword({ email: `${name}@t.ro`, password: PASS })
  if (error) throw error
  return c
}
const as = async (name: string) => { h.client = await login(name); return createSupabaseRepository() }

beforeEach(async () => {
  hash ||= await hashPassword(PASS)
  env = testEnv()
  resetUrlCache()
  const u = env.sql.prepare('INSERT INTO users (id,email,role,password_hash) VALUES (?,?,?,?)')
  for (const [n, r] of [['admin', 'admin'], ['ana', null], ['citeste', null], ['strain', null]]) u.run(`u-${n}`, `${n}@t.ro`, r, hash)
  env.sql.exec(`
    INSERT INTO projects (id,name,prefix,last_number) VALUES ('p','Proiect','P',40),('q','Alt','Q',0);
    INSERT INTO waves (project_id,number,name,position) VALUES ('p',0,'Notițe',0),('p',1,'Backlog',1),('q',0,'Notițe',0),('q',1,'Backlog',1);
    INSERT INTO project_members (user_id,project_id,role) VALUES ('u-ana','p','write'),('u-citeste','p','read');
    INSERT INTO assignees (id,name,user_id) VALUES ('a-ana','Ana','u-ana'),('a-admin','Admin','u-admin'),('a-x','Fără cont',null);
    INSERT INTO issues (id,project_id,title,wave) VALUES ('P-01','p','unu',1),('P-02','p','doi',1),('P-03','p','notiță secretă',0),('Q-01','q','al altora',1);
    INSERT INTO dependencies VALUES ('P-02','P-01'),('P-02','P-03');`)
})

describe('logarea', () => {
  it('refuză parola greșită și blochează după 5 greșeli', async () => {
    const c = client()
    for (let i = 0; i < 5; i++) expect((await c.auth.signInWithPassword({ email: 'ana@t.ro', password: 'gresit' })).error?.status).toBe(400)
    expect((await c.auth.signInWithPassword({ email: 'ana@t.ro', password: PASS })).error?.status).toBe(429)
  })
  it('reîmprospătarea merge de mai multe ori; delogarea omoară și access token-ul', async () => {
    const c = await login('ana')
    const s = (await c.auth.getSession()).data.session!
    for (let i = 0; i < 2; i++) expect((await c.auth.refreshSession({ refresh_token: s.refresh_token })).error).toBeNull()
    await c.auth.signOut()
    const r = await go('https://app.test/rest/v1/issues', { headers: { Authorization: `Bearer ${s.access_token}` } })
    expect(r.status).toBe(401)
    expect((await client().auth.refreshSession({ refresh_token: s.refresh_token })).error?.code).toBe('refresh_token_not_found')
  })
  it('fără token sau cu token măsluit → 401', async () => {
    expect((await go('https://app.test/rest/v1/issues')).status).toBe(401)
    const t = (await (await login('ana')).auth.getSession()).data.session!.access_token
    const [a, b, c] = t.split('.')
    const forged = b64u(new TextEncoder().encode(new TextDecoder().decode(unb64u(b)).replace('u-ana', 'u-admin')))
    expect((await go('https://app.test/rest/v1/issues', { headers: { Authorization: `Bearer ${a}.${forged}.${c}` } })).status).toBe(401)
  })
})

describe('accesul', () => {
  it('fiecare vede doar proiectele lui, fără Notițe dacă n-are drept', async () => {
    const ids = async (n: string) => ((await (await login(n)).from('issues').select('id').order('id')).data ?? []).map((r) => r.id)
    expect(await ids('admin')).toEqual(['P-01', 'P-02', 'P-03', 'Q-01'])
    expect(await ids('ana')).toEqual(['P-01', 'P-02'])
    expect(await ids('strain')).toEqual([])
    env.sql.exec("UPDATE project_members SET can_see_notes=1 WHERE user_id='u-ana'")
    expect(await ids('ana')).toEqual(['P-01', 'P-02', 'P-03'])
  })
  it('dependența spre o notiță ascunsă nu se vede', async () => {
    expect((await (await login('ana')).from('dependencies').select('*')).data).toEqual([{ issue_id: 'P-02', depends_on_id: 'P-01' }])
  })
  it('cititorul nu scrie, membrul nu scoate și nu bagă unde n-are voie', async () => {
    const r = await login('citeste')
    expect((await r.from('issues').update({ title: 'x' }).eq('id', 'P-01').select('id')).data).toEqual([])
    expect((await r.from('issues').insert({ id: 'P-90', project_id: 'p', title: 'x' })).error?.code).toBe('42501')
    expect((await r.from('issues').delete().eq('id', 'P-01').select('id')).data).toEqual([])
    const a = await login('ana')
    expect((await a.from('issues').update({ project_id: 'q' }).eq('id', 'P-01')).error?.code).toBe('42501')
    expect((await a.from('issues').update({ wave: 0 }).eq('id', 'P-01')).error?.code).toBe('42501')
    expect((await a.from('projects').update({ name: 'x' }).eq('id', 'p').select('id')).data).toEqual([])
    expect((await a.from('project_members').insert({ user_id: 'u-ana', project_id: 'q', role: 'write' })).error?.code).toBe('42501')
    expect((await a.from('users' as any).select('*')).error?.code).toBe('PGRST205')
    expect(env.sql.prepare("SELECT title,project_id,wave FROM issues WHERE id='P-01'").get()).toMatchObject({ title: 'unu', project_id: 'p', wave: 1 })
  })
  it('ce e personal nu se vede nici de admin, iar rândul altuia nu se suprascrie', async () => {
    const a = await login('ana')
    expect((await a.from('push_subscriptions').upsert({ user_id: 'u-ana', endpoint: 'https://e', p256dh: 'k', auth: 'a' }, { onConflict: 'endpoint' })).error).toBeNull()
    const adm = await login('admin')
    expect((await adm.from('push_subscriptions').select('id')).data).toEqual([])
    expect((await adm.from('push_subscriptions').upsert({ user_id: 'u-admin', endpoint: 'https://e', p256dh: 'k', auth: 'a' }, { onConflict: 'endpoint' })).error?.code).toBe('42501')
    expect((await a.from('pinned_items').insert({ user_id: 'u-admin', kind: 'list', ref: 'x' })).error?.code).toBe('42501')
  })
  it('funcțiile de serviciu și administrarea sunt închise oamenilor', async () => {
    const a = await login('ana')
    expect((await a.rpc('move_issue_api', { p_id: 'P-01', p_target: 'q' })).error?.code).toBe('42501')
    expect((await a.functions.invoke('admin-users', { body: { action: 'list_users' } })).error).not.toBeNull()
    const adm = await login('admin')
    expect((await adm.functions.invoke('admin-users', { body: { action: 'list_users' } })).data.users).toHaveLength(4)
  })
  it('un filtru necunoscut e eroare, iar o scriere fără filtru e refuzată', async () => {
    const adm = await login('admin')
    expect((await adm.from('issues').select('id').eq("id=1 OR 1", 'x')).error).not.toBeNull()
    expect((await adm.from('issues').select('id').contains('selectors', ['x'])).error?.code).toBe('PGRST100')
    expect((await adm.from('issues').delete()).error?.code).toBe('21000')
  })
})

describe('repository-ul aplicației', () => {
  it('creare, numerotare peste podea, dependențe, citire', async () => {
    const r = await as('ana')
    const i = await r.createIssue({ projectId: 'p', title: 'Nou ț', deps: ['P-01'], dueAt: '2027-01-05T10:00:00+02:00', allDay: false, scenarios: [{ text: 's', kind: 'happy' }] })
    expect(i.id).toBe('P-41')
    const back = (await r.listIssues('p')).find((x) => x.id === 'P-41')!
    expect(back).toMatchObject({ title: 'Nou ț', deps: ['P-01'], dueAt: '2027-01-05T08:00:00.000Z', createdBy: 'u-ana', allDay: false, done: false, urgent: false, scenarios: [{ text: 's', kind: 'happy' }] })
    expect((await r.listDueIssues({ to: '2027-02-01T00:00:00Z', doneFrom: '2027-01-01T00:00:00Z' })).map((x) => x.id)).toEqual(['P-41'])
    expect((await r.updateIssue('P-41', { deps: ['P-02'], done: true })).deps).toEqual(['P-02'])
    expect((await r.listClosedIssues()).map((x) => x.id)).toEqual(['P-41'])
  })
  it('o recurență bifată sare și își ține decalajul mementoului, chiar amânată', async () => {
    const r = await as('ana')
    const due = new Date(Date.now() - 3 * 86_400_000); due.setUTCHours(9, 0, 0, 0)
    const i = await r.createIssue({ projectId: 'p', title: 'zilnic', rrule: 'FREQ=DAILY', dueAt: due.toISOString(), remindAt: new Date(+due - 3_600_000).toISOString() })
    await r.updateIssue(i.id, { snoozedFrom: i.remindAt, remindAt: new Date(+due + 7_200_000).toISOString() })
    const done = await r.updateIssue(i.id, { done: true })
    expect(done.done).toBe(false)
    expect(Date.parse(done.dueAt!)).toBeGreaterThan(Date.now())
    expect(Date.parse(done.dueAt!) - Date.parse(done.remindAt!)).toBe(3_600_000)
    expect(done.snoozedFrom).toBeNull()
  })
  it('coșul: șterge, restaurează cu fir, fișiere și dependențe, apoi golește', async () => {
    const r = await as('ana')
    await r.postToThread({ issueId: 'P-01', projectId: 'p', body: 'salut', handoff: true, to: 'a-ana' })
    await uploadAttachment({ issueId: 'P-01', projectId: 'p', file: new File(['date'], 'a.txt', { type: 'text/plain' }), filename: 'a.txt' })
    await r.deleteIssues(['P-01'])
    const [t] = await r.listTrash()
    expect(t).toMatchObject({ issueId: 'P-01', deletedByName: 'Ana' })
    expect(await r.restoreFromTrash(t.id)).toEqual({ id: 'P-01', originalId: 'P-01' })
    expect((await r.listEvents('P-01')).map((e) => e.kind)).toEqual(['comment', 'handoff'])
    expect(await listAttachments('P-01')).toHaveLength(1)
    expect((await r.listIssues('p')).find((x) => x.id === 'P-02')!.deps).toEqual(['P-01'])
    await r.deleteIssue('P-01')
    await r.purgeFromTrash((await r.listTrash())[0].id)
    expect(await purge(env)).toEqual({ removed: 1 })
    expect(await r.listTrash()).toEqual([])
  })
  it('mutarea: număr nou, firul vine după el, refuz cu dependențe', async () => {
    env.sql.exec("INSERT INTO project_members (user_id,project_id,role) VALUES ('u-ana','q','write')")
    const r = await as('ana')
    await expect(r.moveIssue('P-01', 'q')).rejects.toMatchObject({ code: 'HZM01' })
    env.sql.exec('DELETE FROM dependencies')
    await r.postToThread({ issueId: 'P-01', projectId: 'p', body: 'x' })
    expect((await r.moveIssue('P-01', 'q')).id).toBe('Q-02')
    expect(await r.listEvents('Q-02')).toHaveLength(1)
    expect(await r.listTrash()).toEqual([])
  })
  it('firul: editare doar a ta, vizite, inbox, rezumat', async () => {
    const adm = await as('admin')
    const { events } = await adm.postToThread({ issueId: 'P-01', projectId: 'p', body: 'ia-l', handoff: true, to: 'a-ana' })
    const r = await as('ana')
    expect(await r.listInbox()).toMatchObject([{ issueId: 'P-01', lastForeignAuthor: 'u-admin', seenAt: null }])
    await r.markSeen('P-01')
    expect((await r.threadSummary!('P-01'))).toMatchObject({ count: 2 })
    expect((await r.listInbox())[0].seenAt).not.toBeNull()
    await expect(r.updateComment(events[0].id, 'fals')).rejects.toBeTruthy()
    await expect(r.deleteComment(events[1].id)).rejects.toBeTruthy()
  })
  it('sprinturi, teme, obstacole, fixate, filtre, membri', async () => {
    const r = await as('ana')
    expect((await r.createWave('p', 'S1')).number).toBe(2)
    expect((await r.updateWave('p', 2, { archivedAt: '2027-01-01T00:00:00Z' })).archivedAt).toBe('2027-01-01T00:00:00.000Z')
    const th = await r.createTheme('p', 'Temă', '#fff')
    await r.updateIssue('P-01', { theme: th.key }); await r.deleteTheme('p', th.key)
    expect((await r.listIssues('p'))[0].theme).toBe('')
    const o = await r.createObstacle({ projectId: 'p', title: 'zid', issueIds: ['P-01'] })
    expect((await r.updateObstacle(o.id, { state: 'depasit' })).resolvedAt).not.toBeNull()
    expect(await r.listObstacleLinks('p')).toEqual([{ obstacleId: o.id, issueId: 'P-01' }])
    const f = await r.createSavedFilter({ name: 'F', icon: 'filter', rules: {} as any })
    await r.addPin('filter', f.id); await r.addPin('filter', f.id)
    expect(await r.listPins()).toHaveLength(1)
    await r.deleteSavedFilter(f.id)
    expect(await r.listPins()).toEqual([])
    expect((await r.listProjectMembers('p')).map((m) => m.userId).sort()).toEqual(['u-ana', 'u-citeste'])
    expect(await r.ensureAssigneeForMember('p', 'u-citeste')).toMatchObject({ name: 'citeste' })
    await expect(r.ensureAssigneeForMember('p', 'u-strain')).rejects.toMatchObject({ code: '42501' })
  })
  it('ștergerea unui proiect nu umple coșul', async () => {
    const r = await as('admin')
    await r.deleteProject('p')
    expect(env.sql.prepare('SELECT count(*) n FROM issues_trash').get().n).toBe(0)
    expect(env.sql.prepare("SELECT count(*) n FROM issues WHERE project_id='p'").get().n).toBe(0)
  })
})

describe('ilike', () => {
  const LUNG = 'Mate cu sens: reluăm redesignul (clientul nu e mulțumit)'
  const cauta = async (v: string) => {
    const r = await go(`https://app.test/rest/v1/issues?project_id=eq.p&title=ilike.${encodeURIComponent(v)}&select=id`, { headers: { apikey: 'test-service', Authorization: 'Bearer test-service' } })
    expect(r.status).toBe(200)
    return (await r.json() as { id: string }[]).map((x) => x.id)
  }
  beforeEach(() => {
    const i = env.sql.prepare("INSERT INTO issues (id,project_id,title,wave) VALUES (?,'p',?,1)")
    i.run('P-10', LUNG); i.run('P-11', 'gata 100%'); i.run('P-12', 'gata 100 lei'); i.run('P-13', 'a*b')
  })
  it('un titlu peste 50 de octeți (limita LIKE din D1) se găsește, fără să conteze majusculele', async () => {
    expect(await cauta(LUNG)).toEqual(['P-10'])
    expect(await cauta(LUNG.replace('Mate', 'MATE'))).toEqual(['P-10'])
    expect(await cauta(LUNG + '!')).toEqual([])
  })
  it('un wildcard precedat de \\ e literă, și în titluri lungi', async () => {
    expect(await cauta('gata 100\\%')).toEqual(['P-11'])
    expect(await cauta('a\\*b')).toEqual(['P-13'])
    expect(await cauta('x'.repeat(80) + '\\%\\_')).toEqual([])
  })
  it('wildcardurile merg în continuare', async () => {
    expect(await cauta('gata*')).toEqual(['P-11', 'P-12'])
    expect(await cauta('GATA 100_')).toEqual(['P-11'])
  })
})

describe('fișierele', () => {
  it('urcă, semnează, descarcă, șterge; străinul nu primește link', async () => {
    h.client = await login('ana')
    const a = await uploadAttachment({ issueId: 'P-01', projectId: 'p', file: new File(['<script>'], 'x.html', { type: 'text/html' }), filename: 'ț.html' })
    const url = (await signedUrls([a.path]))[a.path]
    const r = await go(url)
    expect(await r.text()).toBe('<script>')
    expect(r.headers.get('Content-Security-Policy')).toContain('sandbox')
    expect((await go((await signedDownloadUrl(a))!)).headers.get('Content-Disposition')).toContain("filename*=UTF-8''%C8%9B.html")
    expect((await go(url.replace(/token=\d+/, 'token=9999999999'))).status).toBe(400)
    expect((await h.client.storage.from('attachments').upload(a.path, new File(['y'], 'y'))).error?.message).toContain('already exists')
    resetUrlCache(); h.client = await login('strain')
    expect(await signedUrls([a.path])).toEqual({})
    expect((await h.client.storage.from('attachments').upload('p/P-01/z', new File(['y'], 'y'))).error).not.toBeNull()
    h.client = await login('ana')
    await deleteAttachment(a)
    expect((await go(url)).status).toBe(404)
  })
  it('fișierul unei notițe ascunse nu se dă membrului fără drept', async () => {
    h.client = await login('admin')
    const a = await uploadAttachment({ issueId: 'P-03', projectId: 'p', file: new File(['s'], 's'), filename: 's' })
    resetUrlCache(); h.client = await login('ana')
    expect(await signedUrls([a.path])).toEqual({})
  })
})

describe('Android', () => {
  it('cererile din Kotlin: proiect inclus, „ale mele", bifă condiționată de scadență', async () => {
    env.sql.exec("UPDATE issues SET due_at='2027-01-05T08:00:00.000Z', remind_at='2027-01-05T07:00:00.000Z', assignee_id='a-ana' WHERE id='P-01'")
    const t = (await (await login('ana')).auth.getSession()).data.session!.access_token
    const H = { Authorization: `Bearer ${t}`, 'Content-Type': 'application/json' }
    const mine = encodeURIComponent('(assignee_id.eq.a-ana,and(assignee_id.is.null,or(created_by.eq.u-ana,created_by.is.null)))')
    const r = await go(`https://app.test/rest/v1/issues?select=id,remind_at,projects(name,accent,reminders_only)&done=is.false&due_at=lt.2027-02-01T00%3A00%3A00.000Z&or=${mine}&order=due_at.asc&limit=100`, { headers: H })
    expect(await r.json()).toEqual([{ id: 'P-01', remind_at: '2027-01-05T07:00:00.000Z', projects: { name: 'Proiect', accent: null, reminders_only: false } }])
    const done = (due: string) => go(`https://app.test/rest/v1/issues?id=eq.P-01&or=${encodeURIComponent(`(due_at.eq."${due}",rrule.is.null)`)}`, { method: 'PATCH', headers: { ...H, Prefer: 'return=representation' }, body: '{"done":true}' })
    env.sql.exec("UPDATE issues SET rrule='FREQ=DAILY' WHERE id='P-01'")
    expect(await (await done('2027-01-04T08:00:00+00:00')).json()).toEqual([])
    expect((await (await done('2027-01-05T08:00:00+00:00')).json())[0]).toMatchObject({ done: false, due_at: '2027-01-06T08:00:00.000Z' })
    const ids = await go(`https://app.test/rest/v1/issues?select=id&id=in.${encodeURIComponent('("P-01","P-02")')}`, { headers: H })
    expect(await ids.json()).toHaveLength(2)
  })
})

describe('mementourile', () => {
  it('trimite o singură dată, doar cui are voie, și curăță abonamentele moarte', async () => {
    env.sql.exec(`INSERT INTO push_subscriptions (id,user_id,endpoint,p256dh,auth) VALUES ('1','u-admin','https://viu','k','a'),('2','u-ana','https://mort','k','a'),('3','u-strain','https://strain','k','a');
      UPDATE issues SET remind_at='2026-01-01T00:00:00.000Z' WHERE id IN ('P-01','P-03')`)
    const calls: string[] = []
    const send = async (_v: any, s: any, p: string) => { calls.push(`${s.endpoint} ${JSON.parse(p).id}`); return s.endpoint === 'https://mort' ? 410 : 201 }
    await sendReminders(env, Date.now(), send); await sendReminders(env, Date.now(), send)
    expect(calls.sort()).toEqual(['https://mort P-01', 'https://viu P-01', 'https://viu P-03'])
    expect(env.sql.prepare('SELECT count(*) n FROM push_subscriptions').get().n).toBe(2)
  })
  it('butoanele din notificare cer token bun; seria trece la următoarea zi', async () => {
    env.sql.exec("UPDATE issues SET remind_at='2026-01-01T00:00:00.000Z' WHERE id='P-01'")
    expect((await reminderAction(env, { id: 'P-01', action: 'done', token: '1.x' })).status).toBe(401)
    const token = await mintToken('test-action', 'P-01', Date.now())
    expect((await reminderAction(env, { id: 'P-01', action: 'snooze', token })).status).toBe(200)
    expect(env.sql.prepare("SELECT snoozed_from s FROM issues WHERE id='P-01'").get().s).toBe('2026-01-01T00:00:00.000Z')
    await reminderAction(env, { id: 'P-01', action: 'done', token })
    expect(env.sql.prepare("SELECT done FROM issues WHERE id='P-01'").get().done).toBe(1)
    env.sql.exec("UPDATE issues SET rrule='FREQ=DAILY', ping_every=10, due_at='2026-01-02T10:00:00.000Z', remind_at='2026-01-02T09:00:00.000Z' WHERE id='P-02'")
    expect(await rollSeries(env, Date.now())).toBe(1)
    const s = env.sql.prepare("SELECT due_at d, remind_at r FROM issues WHERE id='P-02'").get()
    expect(Date.parse(s.d) - Date.parse(s.r)).toBe(3_600_000)
  })
  it('criptarea push se decriptează cu cheia abonatului, iar semnătura VAPID e validă', async () => {
    const S = crypto.subtle, enc = new TextEncoder()
    const ua = await S.generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, ['deriveBits'])
    const uaPub = new Uint8Array(await S.exportKey('raw', ua.publicKey)); const secret = crypto.getRandomValues(new Uint8Array(16))
    const m = await encrypt({ endpoint: '', p256dh: b64u(uaPub), auth: b64u(secret) }, 'mesaj ț')
    const salt = m.slice(0, 16), pub = m.slice(21, 86), body = m.slice(86)
    const hk = async (s: any, i: any, info: any, n: number) => S.deriveBits({ name: 'HKDF', hash: 'SHA-256', salt: s, info }, await S.importKey('raw', i, 'HKDF', false, ['deriveBits']), n * 8)
    const shared = await S.deriveBits({ name: 'ECDH', public: await S.importKey('raw', pub, { name: 'ECDH', namedCurve: 'P-256' }, false, []) }, ua.privateKey, 256)
    const ikm = await hk(secret, shared, new Uint8Array([...enc.encode('WebPush: info\0'), ...uaPub, ...pub]), 32)
    const key = await S.importKey('raw', await hk(salt, ikm, enc.encode('Content-Encoding: aes128gcm\0'), 16), 'AES-GCM', false, ['decrypt'])
    const out = new Uint8Array(await S.decrypt({ name: 'AES-GCM', iv: await hk(salt, ikm, enc.encode('Content-Encoding: nonce\0'), 12) }, key, body))
    expect(new TextDecoder().decode(out.slice(0, -1))).toBe('mesaj ț')
    const v = await S.generateKey({ name: 'ECDSA', namedCurve: 'P-256' }, true, ['sign', 'verify'])
    const jwk = await S.exportKey('jwk', v.privateKey)
    const head = await vapidHeader({ publicKey: b64u(await S.exportKey('raw', v.publicKey)), privateKey: jwk.d!, subject: 'https://app.test' }, 'https://push.test/x', Date.now())
    const [a, b, s] = /t=([^,]+)/.exec(head)![1].split('.')
    expect(await S.verify({ name: 'ECDSA', hash: 'SHA-256' }, v.publicKey, unb64u(s), enc.encode(`${a}.${b}`))).toBe(true)
  })
})

describe('recurența pe ora României', () => {
  // Fixtures sunt scrise în ora mașinii; aici contează doar când ea e București.
  const inRo = Intl.DateTimeFormat().resolvedOptions().timeZone === 'Europe/Bucharest'
  it.runIf(inRo).each(FIXTURES)('$name', (f) => {
    const r = nextInBucharest(f.rrule, f.due, Date.parse(f.from))
    const p = (n: number) => String(n).padStart(2, '0')
    const d = r && new Date(r)
    expect(d && `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}`).toBe(f.want)
  })
  it('ține ora 09:00 peste schimbarea orei', () => {
    expect(nextInBucharest('FREQ=DAILY', '2027-03-27T07:00:00.000Z', Date.parse('2027-03-27T10:00:00Z'))).toBe('2027-03-28T06:00:00.000Z')
  })
})
