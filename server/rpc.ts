// /rest/v1/rpc/* — fostele funcții SQL. Cele `_api` cer cheia de serviciu.
import { ApiError, batch, dbError, denied, nowIso, rowsOf, type Env, type Row, type Who } from './core'
import { fromDb, table } from './schema'
import { insertJson, nextNumber, usedIds } from './issues'

type Fn = (env: Env, who: Who, a: Row) => Promise<unknown>
const all = (env: Env, sql: string, ...args: unknown[]) => rowsOf(env.DB.prepare(sql).bind(...args.map((x) => x ?? null)))
const one = async (env: Env, sql: string, ...args: unknown[]): Promise<Row | null> => (await all(env, sql, ...args))[0] ?? null

const sees = (w: Who, pid: string, wave = 1) => w.all || (w.members.has(pid) && (wave !== 0 || w.members.get(pid)!.notes))
const writes = (w: Who, pid: string) => w.all || w.members.get(pid)?.role === 'write'
const serviceOnly = (w: Who) => { if (!w.service) throw denied('permission denied for function') }
const provisional = (id: unknown) => {
  if (String(id).includes('-~')) throw new ApiError('HZM05', 'Nu se poate muta: tichetul încă n-a primit numărul de la server.')
}
const FREE_FILES = 'id IN (SELECT value FROM json_each(?1)) AND issue_id=?2 AND event_id IS NULL'

async function move(env: Env, old: Row, dst: Row, wave: number, theme: string | null): Promise<string> {
  const id = old.id as string
  const deps = await all(env, 'SELECT depends_on_id AS o FROM dependencies WHERE issue_id=?1 UNION SELECT issue_id FROM dependencies WHERE depends_on_id=?1', id)
  if (deps.length) {
    const names = deps.map((d) => d.o as string).sort((a, b) => a.length - b.length || (a < b ? -1 : 1)).join(', ')
    throw new ApiError('HZM01', `Nu se poate muta ${id}: are dependențe (${names}). Scoate-le întâi.`)
  }
  if (await one(env, 'SELECT 1 AS x FROM obstacle_issues WHERE issue_id=?1', id)) {
    throw new ApiError('HZM02', `Nu se poate muta ${id}: e legat de un obstacol. Scoate-l întâi.`)
  }
  // Destinatarul rămâne doar dacă are acces și la țintă.
  const keep = await one(env, `SELECT 1 AS x FROM assignees a JOIN users u ON u.id=a.user_id WHERE a.id=?1
    AND (u.role='admin' OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=?2 AND m.user_id=u.id))`, old.assignee_id, dst.id)
  for (let attempt = 1; ; attempt++) {
    const next = await nextNumber(env, dst.id, dst.prefix)
    const row = { ...fromDb(table('issues'), old), id: next, project_id: dst.id, wave, theme, assignee_id: keep ? old.assignee_id : null }
    try {
      await batch(env.DB, [
        ...insertJson(env.DB, 'issues', [row]),
        env.DB.prepare('UPDATE issue_events SET issue_id=?1, project_id=?2 WHERE issue_id=?3').bind(next, dst.id, id),
        env.DB.prepare('UPDATE attachments SET issue_id=?1, project_id=?2 WHERE issue_id=?3').bind(next, dst.id, id),
        env.DB.prepare('UPDATE issue_seen SET issue_id=?1 WHERE issue_id=?2').bind(next, id),
        env.DB.prepare('DELETE FROM issues WHERE id=?1').bind(id),
      ])
      return next
    } catch (e) {
      if (dbError(e).code !== '23505' || attempt >= 3) throw e
    }
  }
}

/** Comentariu + pasă într-o singură scriere. */
async function thread(env: Env, author: string, issue: Row, a: Row): Promise<{ events: Row[]; assignee: string | null }> {
  const body = String(a.p_body ?? '').trim()
  const files = JSON.stringify(a.p_attachment_ids ?? [])
  const hasFiles = await one(env, `SELECT 1 AS x FROM attachments WHERE ${FREE_FILES} LIMIT 1`, files, issue.id)
  const at = Date.now()
  const base = { issue_id: issue.id, project_id: issue.project_id, author_id: author, edited_at: null }
  const events: Row[] = []
  const stmts: D1PreparedStatement[] = []
  if (body || hasFiles) {
    const e = { ...base, id: crypto.randomUUID(), kind: 'comment', body, created_at: new Date(at).toISOString(), handoff_from: null, handoff_to: null }
    events.push(e)
    stmts.push(...insertJson(env.DB, 'issue_events', [e]),
      env.DB.prepare(`UPDATE attachments SET event_id=?3 WHERE ${FREE_FILES}`).bind(files, issue.id, e.id))
  }
  let assignee = issue.assignee_id as string | null
  const to = (a.p_to ?? null) as string | null
  if (a.p_handoff && assignee !== to) {
    // O milisecundă după comentariu, ca firul să-și țină ordinea.
    const e = { ...base, id: crypto.randomUUID(), kind: 'handoff', body: '', created_at: new Date(at + events.length).toISOString(), handoff_from: assignee, handoff_to: to }
    events.push(e)
    stmts.push(env.DB.prepare('UPDATE issues SET assignee_id=?1 WHERE id=?2').bind(to, issue.id), ...insertJson(env.DB, 'issue_events', [e]))
    assignee = to
  }
  stmts.push(env.DB.prepare('INSERT INTO issue_seen (user_id,issue_id,seen_at) VALUES (?1,?2,?3) ON CONFLICT(user_id,issue_id) DO UPDATE SET seen_at=excluded.seen_at')
    .bind(author, issue.id, events.at(-1)?.created_at ?? nowIso()))
  await batch(env.DB, stmts)
  return { events, assignee }
}

async function trashRow(env: Env, who: Who, id: unknown, denyMsg: (name: string) => string): Promise<{ t: Row; p: Row }> {
  const raw = await one(env, 'SELECT * FROM issues_trash WHERE id=?1', id)
  const t = raw && fromDb(table('issues_trash'), raw)
  if (!t || !sees(who, t.project_id, t.issue.wave)) throw new ApiError('HZT01', 'Tichetul nu mai e în coș.')
  const p = (await one(env, 'SELECT * FROM projects WHERE id=?1', t.project_id))!
  if (!writes(who, p.id)) throw new ApiError('HZT02', denyMsg(p.name))
  return { t, p }
}

export const RPC: Record<string, Fn> = {
  async project_issue_ids(env, who, a) {
    return sees(who, a.p_project) ? (await usedIds(env, a.p_project)).map((id) => ({ id })) : []
  },
  async project_member_roster(env, who, a) {
    if (!sees(who, a.p_project_id)) return []
    return all(env, `SELECT u.id AS user_id, u.email FROM users u WHERE u.id=?1
      OR EXISTS(SELECT 1 FROM project_members m WHERE m.project_id=?2 AND m.user_id=u.id)`, who.uid, a.p_project_id)
  },
  async ensure_project_assignee(env, who, a) {
    if (!sees(who, a.p_project_id)) throw denied(`fara acces la proiectul ${a.p_project_id}`)
    const uid = a.p_user_id
    if (uid !== who.uid && !(await one(env, 'SELECT 1 AS x FROM project_members WHERE project_id=?1 AND user_id=?2', a.p_project_id, uid))) {
      throw denied(`utilizatorul nu are acces la proiectul ${a.p_project_id}`)
    }
    await all(env, `INSERT INTO assignees (id,name,user_id) SELECT ?1, coalesce(nullif(substr(email,1,instr(email,'@')-1),''),'membru'), id FROM users WHERE id=?2
      ON CONFLICT(user_id) WHERE user_id IS NOT NULL DO NOTHING`, crypto.randomUUID(), uid)
    return one(env, 'SELECT id,name,user_id FROM assignees WHERE user_id=?1', uid)
  },
  async post_to_thread(env, who, a) {
    if (!who.uid) throw denied('fara sesiune')
    const i = await one(env, 'SELECT * FROM issues WHERE id=?1 AND project_id=?2', a.p_issue_id, a.p_project_id)
    if (!i || !sees(who, i.project_id, i.wave)) throw denied(`tichet inexistent sau invizibil: ${a.p_issue_id}`)
    const wantsWrite = String(a.p_body ?? '').trim() || a.p_attachment_ids?.length || (a.p_handoff && i.assignee_id !== (a.p_to ?? null))
    if (wantsWrite && !writes(who, i.project_id)) throw denied(`fara drept de scriere pe ${i.project_id}`)
    const { events } = await thread(env, who.uid, i, a)
    return { events, issue: fromDb(table('issues'), (await one(env, 'SELECT * FROM issues WHERE id=?1', i.id))!) }
  },
  async post_to_thread_api(env, who, a) {
    serviceOnly(who)
    if (!a.p_author || !(await one(env, 'SELECT 1 AS x FROM assignees WHERE user_id=?1', a.p_author))) throw new ApiError('HZC03', `autor necunoscut: ${a.p_author}`)
    const i = await one(env, 'SELECT * FROM issues WHERE id=?1', a.p_issue_id)
    if (!i) throw new ApiError('HZC01', `tichet inexistent: ${a.p_issue_id}`)
    const says = String(a.p_body ?? '').trim()
      || await one(env, `SELECT 1 AS x FROM attachments WHERE ${FREE_FILES} LIMIT 1`, JSON.stringify(a.p_attachment_ids ?? []), i.id)
    if (!says && !a.p_handoff) throw new ApiError('HZC02', 'comentariu gol')
    // O pasă către cel care îl are deja: nimic de scris, nici măcar vizita.
    if (!says && i.assignee_id === (a.p_to ?? null)) return { events: [], assignee_id: i.assignee_id }
    const r = await thread(env, a.p_author, i, a)
    return { events: r.events, assignee_id: r.assignee }
  },
  async move_issue(env, who, a) {
    provisional(a.p_id)
    const i = await one(env, 'SELECT * FROM issues WHERE id=?1', a.p_id)
    if (!i || !sees(who, i.project_id, i.wave)) throw new ApiError('HZM06', `Tichetul ${a.p_id} nu există.`)
    const src = (await one(env, 'SELECT * FROM projects WHERE id=?1', i.project_id))!
    if (a.p_target === src.id) throw new ApiError('HZM04', `Tichetul e deja în proiectul „${src.name}".`)
    const dst = await one(env, 'SELECT * FROM projects WHERE id=?1', a.p_target)
    if (!dst || !sees(who, dst.id)) throw new ApiError('HZM06', 'Proiectul țintă nu există.')
    for (const p of [src, dst]) if (!writes(who, p.id)) throw new ApiError('HZM03', `Nu ai drept de editare în proiectul „${p.name}".`)
    return move(env, i, dst, dst.current_wave, null)
  },
  async move_issue_api(env, who, a) {
    serviceOnly(who)
    provisional(a.p_id)
    const i = await one(env, 'SELECT * FROM issues WHERE id=?1', a.p_id)
    if (!i) throw new ApiError('HZM06', `Tichetul ${a.p_id} nu există.`)
    if (a.p_target === i.project_id) throw new ApiError('HZM04', `Tichetul e deja în proiectul „${a.p_target}".`)
    const dst = await one(env, 'SELECT * FROM projects WHERE id=?1', a.p_target)
    if (!dst) throw new ApiError('HZM06', 'Proiectul țintă nu există.')
    return move(env, i, dst, a.p_wave ?? dst.current_wave, a.p_theme ?? null)
  },
  async restore_issue(env, who, a) {
    const { t, p } = await trashRow(env, who, a.p_trash_id, (n) => `Nu ai drept de editare în proiectul „${n}".`)
    const row: Row = { ...t.issue }
    // Ce nu mai există între timp se golește, nu blochează restaurarea.
    if (!(await one(env, 'SELECT 1 AS x FROM waves WHERE project_id=?1 AND number=?2', p.id, row.wave))) row.wave = p.current_wave
    if (row.theme && !(await one(env, 'SELECT 1 AS x FROM themes WHERE project_id=?1 AND key=?2', p.id, row.theme))) row.theme = null
    const users = new Set((await all(env, 'SELECT id FROM users')).map((u) => u.id))
    const people = new Set((await all(env, 'SELECT id FROM assignees')).map((u) => u.id))
    const known = (s: Set<string>, v: unknown) => (typeof v === 'string' && s.has(v) ? v : null)
    row.assignee_id = known(people, row.assignee_id)
    row.created_by = known(users, row.created_by)
    if (row.remind_at && Date.parse(row.remind_at) <= Date.now() && !row.reminder_sent_at) row.reminder_sent_at = nowIso()

    const values = (rows: Row[], k: string) => JSON.stringify(rows.map((r) => r[k]))
    const IN = (n: number) => `IN (SELECT value FROM json_each(?${n}))`
    const eventsHere = new Set((await all(env, `SELECT id FROM issue_events WHERE id ${IN(1)}`, values(t.events, 'id'))).map((r) => r.id))
    const filesHere = await all(env, `SELECT id,path FROM attachments WHERE id ${IN(1)} OR path ${IN(2)}`, values(t.attachments, 'id'), values(t.attachments, 'path'))
    const obstacles = await all(env, `SELECT id FROM obstacles WHERE id ${IN(1)}`, JSON.stringify(t.obstacles))
    for (let attempt = 1; ; attempt++) {
      const taken = attempt > 1 || await one(env, 'SELECT 1 AS x FROM issues WHERE id=?1', t.issue_id)
      const id = taken ? await nextNumber(env, p.id, p.prefix) : t.issue_id as string
      const events = (t.events as Row[]).filter((e) => !eventsHere.has(e.id)).map((e): Row => ({
        ...e, issue_id: id, author_id: known(users, e.author_id), handoff_from: known(people, e.handoff_from), handoff_to: known(people, e.handoff_to),
      }))
      const eventIds = new Set<string>([...events.map((e) => e.id), ...eventsHere])
      const files = (t.attachments as Row[]).filter((x) => !filesHere.some((h) => h.id === x.id || h.path === x.path))
        .map((x) => ({ ...x, issue_id: id, event_id: known(eventIds, x.event_id) }))
      const own = (v: string) => (v === t.issue_id ? id : v)
      try {
        await batch(env.DB, [
          ...insertJson(env.DB, 'issues', [{ ...row, id }]),
          ...insertJson(env.DB, 'issue_events', events),
          ...insertJson(env.DB, 'attachments', files),
          ...insertJson(env.DB, 'issue_seen', (t.seen as Row[]).filter((s) => users.has(s.user_id)).map((s) => ({ ...s, issue_id: id }))),
          ...insertJson(env.DB, 'obstacle_issues', obstacles.map((o) => ({ obstacle_id: o.id, issue_id: id })), 'ON CONFLICT DO NOTHING'),
          // Dependența revine doar dacă celălalt capăt există și nu închide un cerc.
          ...(t.deps as Row[]).filter((d) => own(d.issue_id) !== own(d.depends_on_id)).map((d) => env.DB.prepare(`INSERT INTO dependencies (issue_id,depends_on_id) SELECT ?1,?2
            WHERE EXISTS(SELECT 1 FROM issues WHERE id=?1) AND EXISTS(SELECT 1 FROM issues WHERE id=?2)
            AND NOT EXISTS(WITH RECURSIVE reach(id) AS (SELECT ?2 UNION SELECT dd.depends_on_id FROM dependencies dd JOIN reach r ON dd.issue_id=r.id) SELECT 1 FROM reach WHERE id=?1)
            ON CONFLICT DO NOTHING`).bind(own(d.issue_id), own(d.depends_on_id))),
          env.DB.prepare('DELETE FROM issues_trash WHERE id=?1').bind(t.id),
        ])
        return { id, original_id: t.issue_id }
      } catch (e) {
        if (dbError(e).code !== '23505' || attempt >= 4) throw e
      }
    }
  },
  async purge_trash(env, who, a) {
    const { t } = await trashRow(env, who, a.p_trash_id, () => 'Nu ai drept de editare în acest proiect.')
    await batch(env.DB, [
      env.DB.prepare('INSERT INTO storage_purge (path) SELECT value FROM json_each(?1) WHERE true ON CONFLICT DO NOTHING').bind(JSON.stringify(t.paths)),
      env.DB.prepare('DELETE FROM issues_trash WHERE id=?1').bind(t.id),
    ])
    return undefined
  },
  async touch_presence(env, who, a) {
    if (!who.uid) throw denied('fara sesiune')
    await all(env, 'INSERT INTO device_presence (user_id,device,active_at) VALUES (?1,?2,?3) ON CONFLICT(user_id,device) DO UPDATE SET active_at=excluded.active_at',
      who.uid, String(a.p_device), a.p_active ? nowIso() : null)
    return undefined
  },
  async desktop_active(env, who) {
    return !!(await one(env, "SELECT 1 AS x FROM device_presence WHERE user_id=?1 AND device='linux' AND active_at>?2", who.uid, new Date(Date.now() - 75_000).toISOString()))
  },
}
