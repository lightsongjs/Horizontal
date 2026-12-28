import { dbFetch as fetch } from './_db'
// functions/api/tickets.ts

interface Env {
  TICKETS_API_KEY: string
  SUPABASE_URL: string
  SUPABASE_SERVICE_ROLE_KEY: string
}

interface SupabaseIssue {
  id: string
  title: string
  wave: number
  done: boolean
}

interface ListRow extends SupabaseIssue, DueRow {
  project_id: string
  theme: string | null
  assignee_id: string | null
}

import { sbHeaders, resolveProject, nextIssueId, resolveAssignee, resolveAuthor, themeExists } from './_tickets-lib'
import { dueOut, normalizeTheme, parseDue, type DueRow } from './_api-lib'


export const onRequestGet: PagesFunction<Env> = async (context) => {
  const url = new URL(context.request.url)
  const projectParam = url.searchParams.get('project')
  const title = url.searchParams.get('title')
  const waveParam = url.searchParams.get('wave')
  // `theme=<cheie>` filtrează lista; `theme=` (gol) = tichetele fără temă.
  const themeParam = url.searchParams.get('theme')
  // `assignee=<nume|id>` = tichetele pasate omului (`assignee_id`), ca „Ale mele”
  // din aplicație; fără `project` caută în TOATE proiectele. `assignee=` (gol) =
  // nepasate, doar într-un proiect. `done=true|false` filtrează tot pe server.
  const assigneeParam = url.searchParams.get('assignee')
  const doneParam = url.searchParams.get('done')

  const acrossProjects = !projectParam && !title && !!assigneeParam
  if (!projectParam && !acrossProjects) {
    return Response.json({ error: 'missing_params', required: ['project'] }, { status: 400 })
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = context.env
  const headers = sbHeaders(SUPABASE_SERVICE_ROLE_KEY)

  let project: string | null = null
  if (projectParam) {
    const proj = await resolveProject(projectParam, SUPABASE_URL, headers)
    if (!proj) {
      return Response.json({ error: 'project_not_found' }, { status: 404 })
    }
    project = proj.id
  }

  // LIST mode: no title param — return all tickets for project, optionally filtered by wave / theme / assignee / done.
  // Fiecare rând are și tema, dependențele, scadența, proiectul și omul căruia
  // i-a fost pasat, ca să nu fie nevoie de un GET pe tichet.
  if (!title) {
    const filters: string[] = []
    if (project) filters.push(`project_id=eq.${project}`)
    if (waveParam) {
      const waveNum = Number(waveParam)
      if (!Number.isInteger(waveNum) || waveNum < 0) {
        return Response.json({ error: 'invalid_wave' }, { status: 400 })
      }
      filters.push(`wave=eq.${waveNum}`)
    }
    if (themeParam !== null) {
      filters.push(themeParam === '' ? 'or=(theme.is.null,theme.eq.)' : `theme=eq.${encodeURIComponent(themeParam)}`)
    }
    if (doneParam !== null) {
      if (doneParam !== 'true' && doneParam !== 'false') {
        return Response.json({ error: 'invalid_done' }, { status: 400 })
      }
      filters.push(`done=eq.${doneParam}`)
    }
    if (assigneeParam === '') {
      filters.push('assignee_id=is.null')
    } else if (assigneeParam !== null) {
      const assignee = await resolveAssignee(assigneeParam, SUPABASE_URL, headers)
      if (!assignee) {
        return Response.json({ error: 'assignee_not_found' }, { status: 404 })
      }
      filters.push(`assignee_id=eq.${assignee.id}`)
    }
    const res = await fetch(
      `${SUPABASE_URL}/rest/v1/issues?${filters.join('&')}&select=id,project_id,title,wave,done,theme,assignee_id,due_at,all_day,urgent&order=id.asc`,
      { headers }
    )
    if (!res.ok) {
      return Response.json({ error: 'db_error' }, { status: 502 })
    }
    const data = await res.json() as ListRow[]
    // Dependențele rândurilor întoarse, pe bucăți de câte 100 de ID-uri: un URL
    // rămâne scurt, iar fiecare bucată stă sub plafonul de rânduri al PostgREST.
    const depRows: Array<{ issue_id: string; depends_on_id: string }> = []
    for (let i = 0; i < data.length; i += 100) {
      const ids = data.slice(i, i + 100).map((x) => encodeURIComponent(`"${x.id}"`)).join(',')
      const depsRes = await fetch(
        `${SUPABASE_URL}/rest/v1/dependencies?issue_id=in.(${ids})&select=issue_id,depends_on_id&order=issue_id.asc`,
        { headers }
      )
      if (!depsRes.ok) {
        return Response.json({ error: 'db_error' }, { status: 502 })
      }
      depRows.push(...await depsRes.json() as Array<{ issue_id: string; depends_on_id: string }>)
    }
    const depsOf = new Map<string, string[]>()
    for (const d of depRows) depsOf.set(d.issue_id, [...(depsOf.get(d.issue_id) ?? []), d.depends_on_id])
    return Response.json(data.map((i) => ({
      id: i.id,
      projectId: i.project_id,
      title: i.title,
      wave: i.wave,
      done: i.done,
      theme: i.theme || null,
      assigneeId: i.assignee_id ?? null,
      deps: depsOf.get(i.id) ?? [],
      ...dueOut(i),
    })))
  }

  // LOOKUP mode: title provided — return single ticket or 404
  if (!waveParam) {
    return Response.json({ error: 'missing_params', required: ['project', 'title', 'wave'] }, { status: 400 })
  }
  const waveNum = Number(waveParam)
  if (!Number.isInteger(waveNum) || waveNum < 0) {
    return Response.json({ error: 'invalid_wave' }, { status: 400 })
  }

  const encoded = encodeURIComponent(title)
  const res = await fetch(
    `${SUPABASE_URL}/rest/v1/issues?project_id=eq.${project}&title=ilike.${encoded}&wave=eq.${waveNum}&select=id,title,wave,done&limit=1`,
    { headers }
  )
  if (!res.ok) {
    return Response.json({ error: 'db_error' }, { status: 502 })
  }
  const data = await res.json() as SupabaseIssue[]

  if (!data.length) {
    return Response.json({ error: 'not_found' }, { status: 404 })
  }
  return Response.json(data[0])
}

interface CreateBody {
  projectId: string
  title: string
  wave: number
  deps?: string[]
  theme?: string | null
  desc?: string
  /** Câmpul vechi: refuzat dacă are conținut (`notes_removed`), vezi tickets/[id].ts. */
  notes?: string
  assigneeId?: string | null
  /** `"2026-10-24"` (toată ziua) sau `"2026-10-24 15:30"`, ora României. */
  due?: string | null
  urgent?: boolean
  /**
   * Omul în numele căruia creează unealta (nume / id assignee / id cont, legat
   * de un cont) → `created_by`. Lipsă = fără autor uman (`created_by` null),
   * ca înainte. `tk` îl trimite când omul e configurat (`tk whoami --set`).
   */
  author?: string | null
}

export const onRequestPost: PagesFunction<Env> = async (context) => {
  let body: CreateBody
  try {
    body = await context.request.json() as CreateBody
  } catch {
    return Response.json({ error: 'invalid_json' }, { status: 400 })
  }

  // Clienții vechi (ai-client) trimit `notes: ""` la orice creare: golul trece.
  if (typeof body.notes === 'string' ? body.notes !== '' : body.notes != null) {
    return Response.json(
      { error: 'notes_removed', message: 'câmpul notes a fost scos; folosește desc sau un comentariu' },
      { status: 400 },
    )
  }

  const { projectId, title, wave } = body
  const deps = body.deps ?? []

  if (!projectId || !title || wave === undefined || wave === null) {
    return Response.json({ error: 'missing_fields', required: ['projectId', 'title', 'wave'] }, { status: 400 })
  }

  const waveNum = Number(wave)
  if (!Number.isInteger(waveNum) || waveNum < 0) {
    return Response.json({ error: 'invalid_wave' }, { status: 400 })
  }

  const themeIn = normalizeTheme(body.theme)
  if ('error' in themeIn) return Response.json(themeIn, { status: 400 })
  const due = body.due === undefined ? null : parseDue(body.due)
  if (due && 'error' in due) return Response.json({ ...due, expected: 'YYYY-MM-DD sau YYYY-MM-DD HH:MM' }, { status: 400 })
  if (body.urgent !== undefined && typeof body.urgent !== 'boolean') {
    return Response.json({ error: 'invalid_urgent' }, { status: 400 })
  }

  const { SUPABASE_URL, SUPABASE_SERVICE_ROLE_KEY } = context.env
  const headers = sbHeaders(SUPABASE_SERVICE_ROLE_KEY)

  const projResolved = await resolveProject(projectId, SUPABASE_URL, headers)
  if (!projResolved) {
    return Response.json({ error: 'project_not_found' }, { status: 404 })
  }
  const pid = projResolved.id

  // 0. Resolve the assignee: id or name, like projectId. Empty/absent = nobody.
  let assigneeId: string | null = null
  if (body.assigneeId !== undefined && body.assigneeId !== null && body.assigneeId !== '') {
    const who = await resolveAssignee(String(body.assigneeId), SUPABASE_URL, headers)
    if (!who) {
      return Response.json({ error: 'assignee_not_found' }, { status: 422 })
    }
    assigneeId = who.id
  }

  // 0a. Autorul (opțional): `created_by` = contul omului, ca la o creare din aplicație.
  let createdBy: string | null = null
  if (body.author !== undefined && body.author !== null && body.author !== '') {
    if (typeof body.author !== 'string') return Response.json({ error: 'invalid_author' }, { status: 400 })
    const author = await resolveAuthor(body.author, SUPABASE_URL, headers)
    if (!author) return Response.json({ error: 'db_error' }, { status: 502 })
    if ('error' in author) return Response.json({ ...author, author: body.author }, { status: 422 })
    createdBy = author.userId
  }

  // 0b. Tema trebuie să existe în proiect. Înainte, o cheie greșită crea tichetul
  // tăcut, iar el cădea în „Fără temă” — ca la mutarea în alt proiect, refuz.
  if (themeIn.theme !== null) {
    const ok = await themeExists(pid, themeIn.theme, SUPABASE_URL, headers)
    if (ok === null) return Response.json({ error: 'db_error' }, { status: 502 })
    if (!ok) return Response.json({ error: 'theme_not_found', theme: themeIn.theme }, { status: 422 })
  }

  // 1. Validate deps exist
  if (deps.length > 0) {
    const depsRes = await fetch(
      `${SUPABASE_URL}/rest/v1/issues?id=in.(${deps.join(',')})&select=id`,
      { headers }
    )
    if (!depsRes.ok) {
      return Response.json({ error: 'db_error' }, { status: 502 })
    }
    const existing = await depsRes.json() as Array<{ id: string }>
    const existingIds = new Set(existing.map(d => d.id))
    const unknown = deps.filter(d => !existingIds.has(d))
    if (unknown.length > 0) {
      return Response.json({ error: 'invalid_deps', unknown }, { status: 422 })
    }
  }

  // 2. Compute next ID
  const newId = await nextIssueId(pid, projResolved.prefix, SUPABASE_URL, headers)
  if (newId === null) {
    return Response.json({ error: 'db_error' }, { status: 502 })
  }

  // 4. Check for duplicate title in same wave
  const encoded = encodeURIComponent(title)
  const dupRes = await fetch(
    `${SUPABASE_URL}/rest/v1/issues?project_id=eq.${pid}&title=ilike.${encoded}&wave=eq.${waveNum}&select=id&limit=1`,
    { headers }
  )
  if (!dupRes.ok) {
    return Response.json({ error: 'db_error' }, { status: 502 })
  }
  const dups = await dupRes.json() as Array<{ id: string }>
  if (dups.length > 0) {
    return Response.json({ error: 'duplicate_title', existing_id: dups[0].id }, { status: 409 })
  }

  // 5. Insert issue
  const insertRes = await fetch(`${SUPABASE_URL}/rest/v1/issues`, {
    method: 'POST',
    headers,
    body: JSON.stringify({
      id: newId,
      project_id: pid,
      title,
      details: body.desc ?? '',
      theme: themeIn.theme,
      wave: waveNum,
      done: false,
      selectors: [],
      scenarios: [],
      notes: '',
      assignee_id: assigneeId,
      ...(createdBy ? { created_by: createdBy } : {}),
      ...(due ? due : {}),
      ...(body.urgent !== undefined ? { urgent: body.urgent } : {}),
    }),
  })
  if (!insertRes.ok) {
    const err = await insertRes.json()
    return Response.json({ error: 'insert_failed', detail: err }, { status: 500 })
  }

  // 6. Insert dependencies
  if (deps.length > 0) {
    const depsInsertRes = await fetch(`${SUPABASE_URL}/rest/v1/dependencies`, {
      method: 'POST',
      headers,
      body: JSON.stringify(deps.map(depId => ({ issue_id: newId, depends_on_id: depId }))),
    })
    if (!depsInsertRes.ok) {
      const err = await depsInsertRes.json()
      return Response.json({ error: 'deps_insert_failed', detail: err }, { status: 500 })
    }
  }

  return Response.json({
    id: newId, title, wave: waveNum, deps, theme: themeIn.theme,
    ...(due ? { dueAt: due.due_at, allDay: due.all_day } : {}),
    ...(body.urgent !== undefined ? { urgent: body.urgent } : {}),
  }, { status: 201 })
}
