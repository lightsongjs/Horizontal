import { Fragment, useEffect, useMemo, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { repository } from '../data'
import {
  deleteAttachment,
  isRenderableImage,
  listAttachments,
  signedDownloadUrl,
  signedUrls,
  uploadAttachment,
  type Attachment,
} from '../data/attachments'
import { attachmentFilename, shrinkImage } from '../lib/shrinkImage'
import { pickFiles, rejectMessage } from '../lib/pickFiles'
import { errorMessage } from '../lib/errorMessage'
import { buildAssigneeOptions, type AssigneeOption } from '../lib/assigneeOptions'
import { dayOffset, toShortDate, toTimeInput } from '../lib/schedule'
import { useAuth } from '../auth'
import { useHorizontal } from '../store'
import { useCanWrite } from '../hooks'
import { useUI } from '../ui'
import { MarkdownView } from './MarkdownView'
import { AttachmentPicker } from './AttachmentPicker'
import { humanSize, iconFor } from './Attachments'
import { Lightbox } from './Lightbox'
import { Icon } from './Icon'
import type { IssueEvent } from '../lib/types'
import { assigneeLabel, authorDisplay, firstUnreadId, needsSeen, shortAgo, turnOf } from '../lib/thread'
import { invalidateThreadSummary, loadThreadSummary } from '../data/threadSummary'
import { composerOpen } from '../lib/composer'

/** Doar în modul Supabase — la fel ca `Attachments.tsx`: attachment-urile n-au
 *  sens în modul local seeded. */
const ATTACHMENTS_ENABLED = import.meta.env.VITE_DATA_SOURCE === 'supabase'

/**
 * Ora unui eveniment din fir, cu data în față dacă nu e de azi. Fără asta, un
 * schimb de replici pe mai multe zile — exact cazul de utilizare al firului —
 * arăta „14:32" la tot, inclusiv la cele 266 de note migrate din vechiul câmp
 * de notițe. Aceleași `toShortDate`/`toTimeInput` ca peste tot în aplicație
 * (`DueChip.tsx`) — nu un al treilea format de dată.
 */
function eventTime(iso: string, now: Date): string {
  return dayOffset(iso, now) === 0 ? toTimeInput(iso) : `${toShortDate(iso)} ${toTimeInput(iso)}`
}

/** Răspunsuri începute în foaia de telefon, pe tichet (cât trăiește pagina). */
const drafts = new Map<string, string>()

/** Ziua, ca separator între mesaje: „azi”, „ieri”, altfel data. */
function eventDay(iso: string, now: Date): string {
  const off = dayOffset(iso, now)
  return off === 0 ? 'azi' : off === -1 ? 'ieri' : toShortDate(iso)
}

/**
 * Firul unui tichet: comentarii și pase, cronologic, plus caseta de scris.
 *
 * Trei lucruri pe care nu le face, deliberat:
 *  - NU are `overflow` propriu. În modal, coloana dreaptă se derulează deja; în
 *    panoul docat se derulează corpul întreg. Un al treilea scroller ar face
 *    firul inaccesibil în modal.
 *  - NU se randează pe un tichet nesalvat. `existing` e undefined până la
 *    primul save, iar salvarea remontează formularul.
 *  - NU salvează tichetul. „Trimite" scrie în fir; săgeata din antet salvează
 *    tichetul. Două butoane, două înțelesuri.
 */
export function Thread({ issueId, projectId, onDirtyChange, onHandoff, reveal, foot, keepDraft }: {
  issueId: string
  projectId: string
  /**
   * Deschis din rândul de fir al foii de telefon: după încărcare, firul se
   * derulează în vedere (la separatorul „nou", dacă e unul). Fără focus în
   * casetă — deschizi ca să citești, tastatura ar acoperi comentariul.
   */
  reveal?: boolean
  /** Unde stă caseta de scris: subsolul fix al tichetului. */
  foot: HTMLElement | null
  /** Foaia de telefon se închide fără întrebare: ciorna rămâne pentru data viitoare. */
  keepDraft?: boolean
  onDirtyChange(dirty: boolean): void
  /**
   * Cine ține tichetul ACUM, după o pasă reușită din fir. `IssueForm` ține
   * propriul `assigneeId` local (folosit și la salvare) — fără raportarea
   * asta, o pasă mută baza dar nu și starea locală: formularul rămâne murdar
   * pe veci, iar o atingere pe săgeata de salvare ar retrimite assignee-ul
   * VECHI, anulând pasa în tăcere. Chemat DOAR când chiar s-a cerut o pasă
   * (nu la un comentariu simplu), ca să nu suprascrie o alegere nesalvată din
   * selectorul „Assigned to" al formularului.
   */
  onHandoff(to: string | null): void
}) {
  const { assignees, projectMembers, ensureAssigneeForMember, byId, upsertIssue, refreshInbox, projects, markInboxSeen } = useHorizontal()
  const { pushSheet, showToast } = useUI()
  const prefixes = projects.map((p) => p.prefix)
  const project = projects.find((p) => p.id === projectId)
  const openRef = (id: string) => (byId[id] ? pushSheet({ kind: 'issue', issueId: id }) : showToast(`${id} nu e încărcat — deschide-i proiectul.`))
  const { session } = useAuth()
  const canWrite = useCanWrite()
  // `localRepository` semnează firul cu 'local' (vezi `postToThread` de-acolo)
  // cât timp nu există sesiune Supabase — aceeași convenție ține și aici, ca
  // „e al meu" să răspundă corect în ambele moduri.
  const myUserId = session?.user.id ?? 'local'

  const [events, setEvents] = useState<IssueEvent[]>([])
  const [loading, setLoading] = useState(true)
  const [loadError, setLoadError] = useState<string | null>(null)

  // Atașamentele TUTUROR evenimentelor tichetului — o singură cerere, grupată
  // în client pe `eventId`. Bara tichetului (`Attachments.tsx`, montată mai
  // sus în `IssueForm`) le arată pe toate laolaltă; aici arătăm doar cele
  // legate de comentariul respectiv. Un fișier nu dispare din bară când
  // capătă `eventId` — „am atașat ceva" trebuie să rămână adevărat acolo unde
  // omul se uită dintâi, iar bara e singurul loc care numără TOATE fișierele
  // tichetului.
  const [allAttachments, setAllAttachments] = useState<Attachment[]>([])
  const [urls, setUrls] = useState<Record<string, string>>({})
  const [broken, setBroken] = useState<Set<string>>(new Set())
  const [lightbox, setLightbox] = useState<{ images: Attachment[]; id: string } | null>(null)

  const [body, setBody] = useState(() => drafts.get(issueId) ?? '')
  useEffect(() => {
    if (!body) drafts.delete(issueId)
    else if (keepDraft) drafts.set(issueId, body)
  }, [body, issueId, keepDraft])
  const [to, setTo] = useState<string | null | undefined>(undefined)
  const [toOpen, setToOpen] = useState(false)
  const [linkingTo, setLinkingTo] = useState(false)
  const [pending, setPending] = useState<Attachment[]>([])
  const [busy, setBusy] = useState(0)
  const [attMessage, setAttMessage] = useState<string | null>(null)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState<string | null>(null)
  const textareaRef = useRef<HTMLTextAreaElement>(null)
  const restFileRef = useRef<HTMLInputElement>(null)
  /** Focusul e undeva în caseta de comentariu — vezi `composerOpen`. */
  const [composeFocus, setComposeFocus] = useState(false)

  // Editarea unui comentariu propriu: un singur rând deodată, ciorna locală.
  // `edit.original` e textul de la deschidere — murdăria se compară cu el.
  const [edit, setEdit] = useState<{ id: string; draft: string; original: string } | null>(null)
  const [savingEdit, setSavingEdit] = useState(false)

  /** Primul eveniment necitit la deschidere — separatorul „nou" stă deasupra lui. */
  const [unreadFrom, setUnreadFrom] = useState<string | null>(null)
  const rootRef = useRef<HTMLDivElement>(null)
  const markSeenRef = useRef(markInboxSeen)
  markSeenRef.current = markInboxSeen
  /** Firul are ceva străin necitit și n-a fost încă văzut pe ecran. */
  const [seenPending, setSeenPending] = useState(false)

  useEffect(() => {
    let alive = true
    setLoading(true)
    setLoadError(null)
    setSeenPending(false)
    // Vizita mea vine din rezumatul firului (de obicei deja în memorie, cerut
    // de foaia de telefon) — luată ÎNAINTE de a marca firul citit, altfel
    // separatorul „nou" n-ar avea niciodată ce arăta.
    Promise.all([repository.listEvents(issueId), loadThreadSummary(issueId)])
      .then(([evs, summary]) => {
        if (!alive) return
        setEvents(evs)
        const seenAt = summary ? summary.seenAt : undefined
        setUnreadFrom(firstUnreadId(evs, seenAt, myUserId))
        // Citit = VĂZUT, nu încărcat: marcarea așteaptă ca firul să intre în
        // vedere (efectul de mai jos). În panou firul stă sub descriere, iar
        // un „nou" stins la încărcare s-ar fi stins înainte să-l vezi.
        setSeenPending(needsSeen(evs, seenAt, myUserId))
      })
      .catch((e) => { if (alive) setLoadError(errorMessage(e)) })
      .finally(() => { if (alive) setLoading(false) })
    return () => { alive = false }
  }, [issueId, myUserId])

  // Derularea la fir, după ce evenimentele chiar sunt în DOM. `block: 'start'`
  // pe separator (sau pe eticheta „Fir"): primul lucru nou e sus, nu sub degetul
  // de jos. Doar o dată, la prima încărcare.
  const revealed = useRef(false)
  useEffect(() => {
    if (!reveal || loading || revealed.current) return
    revealed.current = true
    const el = rootRef.current?.querySelector('.thread-new') ?? rootRef.current
    el?.scrollIntoView({ block: 'start' })
  }, [reveal, loading])

  // Firul e citit când intră în vedere — pe telefon și pe desktop, nu doar din
  // „Ale mele". Se urmărește separatorul „nou" (primul lucru necitit), altfel
  // tot firul; `IntersectionObserver` ține cont și de decuparea panoului care
  // derulează. Fără el (jsdom), se marchează direct, ca înainte.
  useEffect(() => {
    if (!seenPending || loading) return
    const root = rootRef.current
    const el = root?.querySelector('.thread-new') ?? root
    if (!el) return
    const mark = () => { setSeenPending(false); void markSeenRef.current(issueId, { quiet: true }) }
    if (typeof IntersectionObserver === 'undefined') { mark(); return }
    const io = new IntersectionObserver((entries) => {
      if (!entries.some((e) => e.isIntersecting)) return
      io.disconnect()
      mark()
    })
    io.observe(el)
    return () => io.disconnect()
  }, [seenPending, loading, issueId])

  const loadAttachments = async () => {
    if (!ATTACHMENTS_ENABLED) return
    try {
      const list = await listAttachments(issueId)
      setAllAttachments(list)
      const images = list.filter((a) => isRenderableImage(a.contentType))
      // Un singur apel pentru toate căile — la fel ca `Attachments.tsx`.
      // `signedUrls` însuși memorează rezultatul (vezi `rememberUrls`), deci a
      // doua cerere pentru aceleași poze (bara tichetului, deja randată mai
      // sus) nu mai lovește rețeaua.
      if (images.length) setUrls(await signedUrls(images.map((a) => a.path)))
    } catch {
      // Atașamentele de sub comentarii sunt un plus, nu calea critică a
      // firului: un eșec aici nu trebuie să ascundă comentariile deja
      // încărcate cu succes.
    }
  }

  useEffect(() => { void loadAttachments() /* eslint-disable-next-line react-hooks/exhaustive-deps */ }, [issueId])

  // Murdăria draftului se calculează într-UN SINGUR loc, din toate trei:
  // textul netrimis, atașamentele deja urcate (`pending`) și destinatarul ales
  // (`to`). Înainte doar textul conta — un fișier urcat sau un „către…" ales
  // treceau formularul drept curat, iar un click pe alt rând din listă comuta
  // firul fără nicio avertizare, lăsând fișierul orfan în storage (event_id
  // null). `to !== undefined` e starea „am ales ceva", inclusiv „către Nimeni"
  // (`to === null`) — vezi `canSubmit`.
  // O editare deschisă și schimbată e murdărie la fel ca o ciornă netrimisă:
  // un click pe alt rând ar fi aruncat-o în tăcere.
  const editDirty = edit !== null && edit.draft !== edit.original
  useEffect(() => {
    onDirtyChange(body.trim() !== '' || pending.length > 0 || to !== undefined || editDirty)
  }, [body, pending, to, editDirty, onDirtyChange])

  const attachmentsByEvent = useMemo(() => {
    const map = new Map<string, Attachment[]>()
    for (const a of allAttachments) {
      if (!a.eventId) continue
      const arr = map.get(a.eventId)
      if (arr) arr.push(a)
      else map.set(a.eventId, [a])
    }
    return map
  }, [allAttachments])

  const openAttachment = async (a: Attachment, group: Attachment[]) => {
    if (isRenderableImage(a.contentType)) {
      setLightbox({ images: group.filter((x) => isRenderableImage(x.contentType)), id: a.id })
      return
    }
    try {
      const url = await signedDownloadUrl(a)
      if (url) window.location.href = url
      else setAttMessage('Fișierul nu s-a putut descărca.')
    } catch (e) {
      setAttMessage(errorMessage(e))
    }
  }

  const pickAttachments = async (files: File[]) => {
    const picked = pickFiles({ types: ['Files'], files })
    const msg = rejectMessage(picked.rejected)
    if (msg) setAttMessage(msg)
    if (picked.accept.length === 0) return
    setBusy((n) => n + picked.accept.length)
    for (const [index, original] of picked.accept.entries()) {
      try {
        const small = await shrinkImage(original)
        const base = picked.renamed[index] ?? original.name
        const changed = small !== original
        const filename = attachmentFilename(base, changed ? (small.type as 'image/jpeg' | 'image/webp') : null)
        const saved = await uploadAttachment({ issueId, projectId, file: small, filename })
        setPending((prev) => [...prev, saved])
      } catch (e) {
        setAttMessage(errorMessage(e))
      } finally {
        setBusy((n) => n - 1)
      }
    }
  }

  const removePending = (a: Attachment) => {
    setPending((prev) => prev.filter((x) => x.id !== a.id))
    // Cel mai bun efort: dacă ștergerea eșuează, fișierul rămâne orfan (fără
    // event_id), găsit mai târziu de `scripts/storage-report.mjs` — nu de ce
    // să blocăm scoaterea din compunere pe o eroare de rețea.
    void deleteAttachment(a).catch(() => {})
  }

  // `busy > 0` = un upload de atașament încă în zbor: fără gardă, „Trimite"
  // pleca înaintea răspunsului de upload, iar comentariul ajungea pe fir fără
  // fișierul pe care omul tocmai îl alesese.
  const canSubmit = canWrite && !sending && busy === 0 && (body.trim() !== '' || pending.length > 0 || to !== undefined)

  const composeOpen = composerOpen({ focused: composeFocus, body, pending: pending.length, busy, to })
  // „Ana așteaptă răspunsul tău”: închisă de om, tace până la următorul mesaj.
  const issue = byId[issueId]
  const [skipped, setSkipped] = useState(() => { try { return localStorage.getItem(`hz-turn-skip:${issueId}`) } catch { return null } })
  const turn = useMemo(() => {
    const t = issue && !loading ? turnOf(events, issue, assignees, myUserId) : null
    return t && t.eventId === skipped ? null : t
  }, [issue, loading, events, assignees, myUserId, skipped])
  const skipTurn = () => {
    if (!turn) return
    setSkipped(turn.eventId)
    try { localStorage.setItem(`hz-turn-skip:${issueId}`, turn.eventId) } catch { /* doar sesiunea */ }
  }
  const toLast = () => rootRef.current?.querySelector('.thread-events > :last-child')?.scrollIntoView({ block: 'nearest', behavior: 'smooth' })
  // Formularul mare: conversația are coloana ei, deschisă la ultimul mesaj.
  useEffect(() => {
    const conv = loading ? null : rootRef.current?.closest<HTMLElement>('.conv')
    if (!conv || conv.scrollHeight <= conv.clientHeight || getComputedStyle(conv).overflowY !== 'auto') return
    const fresh = conv.querySelector('.thread-new')
    if (fresh) fresh.scrollIntoView({ block: 'start' })
    else conv.scrollTop = conv.scrollHeight
  }, [loading])
  // Avatarul tău din rândul în repaus: aceleași inițiale ca pe comentariile tale.
  const myInitials = authorDisplay(myUserId, assignees, myUserId).initials ?? 'EU'

  const assigneeOptions = buildAssigneeOptions(assignees, projectMembers, session?.user.id ?? null)

  /**
   * Un membru cu acces la proiect, dar fără rând încă în `assignees`, îl
   * capătă acum (`ensure_project_assignee`) — vezi contractul din
   * `ensureAssigneeForMember`. Cele DOUĂ kind-uri din `AssigneeOption` ajung
   * la același `setTo(id real)`, ca „Trimite și pasează" să nu trebuiască să
   * știe diferența.
   */
  const selectTo = async (opt: AssigneeOption) => {
    if (opt.kind === 'assignee') { setTo(opt.id); setToOpen(false); return }
    if (linkingTo) return
    setLinkingTo(true)
    try {
      const a = await ensureAssigneeForMember(projectId, opt.userId)
      setTo(a.id)
      setToOpen(false)
    } catch (e) {
      setSendError(errorMessage(e))
    } finally {
      setLinkingTo(false)
    }
  }

  const send = async () => {
    if (!canSubmit) return
    setSending(true)
    setSendError(null)
    try {
      const res = await repository.postToThread({
        issueId,
        projectId,
        body: body.trim(),
        handoff: to !== undefined,
        to: to ?? null,
        attachmentIds: pending.map((a) => a.id),
      })
      setEvents((prev) => [...prev, ...res.events])
      setUnreadFrom(null) // am răspuns, deci am citit
      invalidateThreadSummary(issueId)
      // `res.issue` NU poartă `deps` (`to_jsonb(i)` din `post_to_thread` citește
      // doar tabela `issues`) — păstrăm `deps` din tichetul vechi al store-ului.
      // Dacă tichetul vechi lipsește din store (n-ar trebui, dar dacă totuși),
      // NU scriem un tichet fără dependențe — mai bine store-ul rămâne
      // neschimbat decât să inventăm `deps: []` peste unul real.
      const prevIssue = byId[issueId]
      if (prevIssue) upsertIssue({ ...res.issue, deps: prevIssue.deps })
      // Firul e sursa de adevăr pentru cine ține tichetul acum. Dacă am CERUT
      // o pasă (`to !== undefined`), `IssueForm` trebuie să-și resincronizeze
      // `assigneeId` local — altfel formularul rămâne murdar pe veci ȘI o
      // atingere pe săgeata de salvare ar retrimite assignee-ul vechi peste
      // pasa abia făcută. La un comentariu simplu (`to === undefined`) NU
      // atingem nimic: am suprascrie o alegere nesalvată din „Assigned to".
      if (to !== undefined) onHandoff(res.issue.assigneeId)
      setBody('')
      setTo(undefined)
      setPending([]) // cele trei resetări de mai sus curăță și murdăria — vezi efectul unificat
      void loadAttachments() // atașamentele proaspăt trimise capătă acum un event_id
      // Cutia de pase (badge + listă „Ale mele") nu se atinge de `upsertIssue`:
      // fără reîmprospătare, un tichet trimis înapoi rămâne vizibil acolo până
      // la un refresh întreg. Best-effort: un eșec aici nu anulează trimiterea.
      void refreshInbox()
    } catch (e) {
      setSendError(errorMessage(e))
    } finally {
      setSending(false)
    }
  }

  const startEdit = (e: IssueEvent) => setEdit({ id: e.id, draft: e.body, original: e.body })
  const cancelEdit = () => setEdit(null)

  /**
   * Optimist: textul nou apare pe loc, iar la eșec revine cel vechi și un
   * toast spune de ce. `editedAt` îl pune baza (garda `issue_events_guard`) —
   * ecoul optimist nu-l inventează, îl ia din răspuns.
   */
  const saveEdit = async () => {
    if (!edit || savingEdit) return
    const next = edit.draft.trim()
    if (next === '') return
    if (next === edit.original) { setEdit(null); return }
    const prev = events.find((x) => x.id === edit.id)
    if (!prev) { setEdit(null); return }
    setSavingEdit(true)
    setEvents((list) => list.map((x) => (x.id === prev.id ? { ...x, body: next } : x)))
    setEdit(null)
    try {
      const saved = await repository.updateComment(prev.id, next)
      setEvents((list) => list.map((x) => (x.id === saved.id ? saved : x)))
      invalidateThreadSummary(issueId)
    } catch (err) {
      setEvents((list) => list.map((x) => (x.id === prev.id ? prev : x)))
      showToast(`Comentariul nu s-a salvat: ${errorMessage(err)}`)
    } finally {
      setSavingEdit(false)
    }
  }

  /**
   * Optimist, ca editarea: rândul dispare pe loc și revine la eșec. Fișierele
   * comentariului se șterg DUPĂ ce a reușit — invers, un eșec le-ar pierde
   * degeaba; așa, cel mult rămân pe tichet (`event_id` → null).
   */
  const removeComment = async (e: IssueEvent) => {
    if (!window.confirm('Ștergi comentariul? Nu se poate anula.')) return
    const files = attachmentsByEvent.get(e.id) ?? []
    if (edit?.id === e.id) setEdit(null)
    setEvents((list) => list.filter((x) => x.id !== e.id))
    try {
      await repository.deleteComment(e.id)
      invalidateThreadSummary(issueId)
      if (files.length > 0) {
        const gone = new Set(files.map((a) => a.id))
        setAllAttachments((list) => list.filter((a) => !gone.has(a.id)))
        for (const a of files) void deleteAttachment(a).catch(() => {})
      }
    } catch (err) {
      setEvents((list) => [...list, e].sort((a, b) => a.createdAt.localeCompare(b.createdAt)))
      showToast(`Comentariul nu s-a șters: ${errorMessage(err)}`)
    }
  }

  return (
    // `tabIndex={-1}`: rândul de fir de sus (`SheetThreadRow` din panou) mută
    // focusul aici, nu în casetă — derulezi ca să citești.
    <div className="thread" ref={rootRef} tabIndex={-1} style={project?.accent ? ({ ['--pc' as string]: project.accent }) : undefined}>
      {loading && <p className="thread-loading">Se încarcă…</p>}
      {loadError && <div className="banner">{loadError}</div>}

      {!loading && !loadError && (
        <div className="thread-events">
          {events.length === 0 && <p className="thread-empty">Niciun mesaj încă.</p>}
          {(() => {
            const now = new Date()
            const unreadIdx = unreadFrom ? events.findIndex((x) => x.id === unreadFrom) : -1
            return events.map((e, i) => {
            const day = eventDay(e.createdAt, now)
            const dayRow = i === 0 || eventDay(events[i - 1].createdAt, now) !== day
              ? <div className="thread-day">{day}</div>
              : null
            const sep = i === unreadIdx
              ? <div className="thread-new" role="separator" aria-label="Necitite de aici">mesaj nou</div>
              : null
            // Necitit = după separator și al altcuiva: fondul pe accent-soft.
            const fresh = unreadIdx >= 0 && i >= unreadIdx && e.authorId !== null && e.authorId !== myUserId
            if (e.kind === 'handoff') {
              return (
                <Fragment key={e.id}>
                  {dayRow}
                  {sep}
                  <div className="thread-handoff">
                    {assigneeLabel(e.handoffFrom, assignees)} → {assigneeLabel(e.handoffTo, assignees)}
                    <span className="thread-handoff-time">{toTimeInput(e.createdAt)}</span>
                  </div>
                </Fragment>
              )
            }
            const author = authorDisplay(e.authorId, assignees, myUserId)
            const group = attachmentsByEvent.get(e.id) ?? []
            return (
              <Fragment key={e.id}>
              {dayRow}
              {sep}
              <div className={`thread-comment${author.mine ? ' mine' : ''}${fresh ? ' fresh' : ''}`}>
                <span className={`thread-avatar${author.initials === null ? ' empty' : ''}`}>
                  {author.initials}
                </span>
                <div className="thread-comment-body">
                  <div className="thread-comment-card">
                    <div className="thread-comment-head">
                      <span className="thread-comment-name">{author.name}</span>
                      <span className="thread-comment-time">
                        {toTimeInput(e.createdAt)}
                        {e.editedAt && <span className="thread-comment-edited" title={`Editat ${eventTime(e.editedAt, now)}`}> · editat</span>}
                      </span>
                      {author.mine && canWrite && edit?.id !== e.id && (
                        <button
                          type="button"
                          className="thread-edit-btn"
                          onClick={() => startEdit(e)}
                          aria-label="Editează comentariul"
                          title="Editează"
                        >
                          <Icon name="edit" size={13} />
                        </button>
                      )}
                      {author.mine && canWrite && edit?.id !== e.id && (
                        <button
                          type="button"
                          className="thread-edit-btn thread-del-btn"
                          onClick={() => void removeComment(e)}
                          aria-label="Șterge comentariul"
                          title="Șterge"
                        >
                          <Icon name="trash" size={13} />
                        </button>
                      )}
                    </div>
                    {edit?.id === e.id ? (
                      <div className="thread-edit">
                        <textarea
                          className="thread-textarea"
                          spellCheck={false}
                          value={edit.draft}
                          autoFocus
                          onFocus={(ev) => { const n = ev.currentTarget.value.length; ev.currentTarget.setSelectionRange(n, n) }}
                          onChange={(ev) => setEdit({ ...edit, draft: ev.target.value })}
                          onKeyDown={(ev) => {
                            // stopPropagation: Esc ar închide foaia/panoul, iar
                            // Ctrl+Enter ar salva tichetul (ascultători pe window).
                            if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); cancelEdit() }
                            else if (ev.key === 'Enter' && (ev.ctrlKey || ev.metaKey)) { ev.preventDefault(); ev.stopPropagation(); void saveEdit() }
                          }}
                        />
                        <div className="thread-actions">
                          <span className="thread-edit-hint">Ctrl+↵ salvează · Esc renunță</span>
                          <button type="button" className="thread-cancel-btn" onClick={cancelEdit}>Renunță</button>
                          <button
                            type="button"
                            className="thread-send-btn thread-edit-save"
                            disabled={edit.draft.trim() === ''}
                            onClick={() => void saveEdit()}
                          >
                            Salvează
                          </button>
                        </div>
                      </div>
                    ) : e.body && <MarkdownView className="thread-comment-text" text={e.body} prefixes={prefixes} onRef={openRef} />}
                    {group.length > 0 && (
                      <div className="att-strip thread-comment-atts">
                        {group.map((a) => {
                          const isImg = isRenderableImage(a.contentType)
                          const url = urls[a.path]
                          const shown = isImg && url && !broken.has(a.path)
                          return (
                            <span key={a.id} className={`att-chip ${isImg ? 'img' : 'file'}`}>
                              <button
                                className="att-open"
                                onClick={() => void openAttachment(a, group)}
                                title={`${a.filename} · ${humanSize(a.size)}`}
                              >
                                {shown ? (
                                  <img
                                    src={url}
                                    alt={a.filename}
                                    loading="lazy"
                                    onError={() => setBroken((prev) => new Set(prev).add(a.path))}
                                  />
                                ) : isImg ? (
                                  <span className="att-ic off"><Icon name="fileImage" size={20} /></span>
                                ) : (
                                  <>
                                    <span className="att-ic"><Icon name={iconFor(a.contentType, a.filename)} size={20} /></span>
                                    <span className="att-name">{a.filename}</span>
                                  </>
                                )}
                              </button>
                            </span>
                          )
                        })}
                      </div>
                    )}
                  </div>
                </div>
              </div>
              </Fragment>
            )
          }) })()}
        </div>
      )}

      {attMessage && (
        <div className="thread-att-msg" role="status">
          {attMessage}
          <button type="button" onClick={() => setAttMessage(null)} aria-label="Închide mesajul">
            <Icon name="close" size={13} />
          </button>
        </div>
      )}

      {foot && createPortal(<>
      {turn && (
        // Focusul rămâne în casetă la apăsare: altfel ea se strânge, banda coboară
        // de sub deget și atingerea se pierde.
        <div className={`turn ${turn.kind}`} onMouseDown={(e) => e.preventDefault()} style={project?.accent ? ({ ['--pc' as string]: project.accent }) : undefined}>
          <span className="turn-av" aria-hidden="true">{turn.initials}</span>
          <button type="button" className="turn-t" onClick={toLast} title="Arată mesajul">
            <span><b>{turn.kind === 'mine' ? `${turn.who} așteaptă răspunsul tău` : `Aștepți răspunsul lui ${turn.who}`}</b> {shortAgo(turn.at, new Date())}</span>
            {turn.kind === 'mine' && turn.body && <q>{turn.body}</q>}
          </button>
          <button type="button" className="turn-x" onClick={skipTurn} aria-label="Ascunde" title="Nu mai arăta până la următorul mesaj"><Icon name="close" size={15} /></button>
        </div>
      )}
      {/* Caseta de comentariu (`composerOpen`): în repaus un rând — avatarul
          tău, textul, agrafa; deschisă, acțiunile stau ÎN casetă. Textarea-ul
          e ACELAȘI element în ambele stări (al doilea copil din
          `.thread-field`), deci focusul și cursorul trec neatinse. */}
      {canWrite && (
      <div
        className={`thread-compose${composeOpen ? ' open' : ''}`}
        onFocus={() => setComposeFocus(true)}
        onBlur={(e) => { if (!e.currentTarget.contains(e.relatedTarget as Node | null)) setComposeFocus(false) }}
        onMouseDown={(e) => {
          // Rândul întreg e țintă: o atingere pe avatar scrie, ca pe text.
          if (composeOpen || (e.target as HTMLElement).closest('textarea, button')) return
          e.preventDefault()
          textareaRef.current?.focus()
        }}
      >
        {pending.length > 0 && (
          <div className="thread-pending">
            {pending.map((a) => (
              <span key={a.id} className="thread-pending-chip">
                <Icon name={isRenderableImage(a.contentType) ? 'fileImage' : 'attachment'} size={13} />
                <span className="thread-pending-name">{a.filename}</span>
                <button type="button" onClick={() => removePending(a)} aria-label={`Scoate ${a.filename}`}>
                  <Icon name="close" size={11} />
                </button>
              </span>
            ))}
          </div>
        )}

        <div className="thread-field">
          {!composeOpen && <span className="thread-me" aria-hidden="true">{myInitials}</span>}
          <textarea
            ref={textareaRef}
            className="thread-textarea"
            spellCheck={false}
            rows={1}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            placeholder={turn?.kind === 'mine' ? 'Scrie un răspuns…' : 'Scrie un comentariu…'}
            aria-label="Comentariu nou"
            onKeyDown={(e) => {
              if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); void send() }
            }}
          />
          {/* Agrafa din repaus alege direct un fișier. Nu ia focusul (altfel
              caseta s-ar deschide sub deget și butonul ar dispărea înainte de
              click); urcarea în curs ține apoi caseta deschisă. */}
          {!composeOpen && ATTACHMENTS_ENABLED && (
            <button
              type="button"
              className="thread-clip"
              aria-label="Atașează un fișier"
              title="Atașează un fișier"
              onPointerDown={(e) => e.preventDefault()}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => restFileRef.current?.click()}
            >
              <Icon name="attachment" size={16} />
            </button>
          )}
        </div>
        {ATTACHMENTS_ENABLED && (
          <input
            ref={restFileRef}
            className="att-pick-input"
            type="file"
            multiple
            tabIndex={-1}
            onChange={(e) => {
              const files = Array.from(e.target.files ?? [])
              e.target.value = ''
              if (files.length > 0) void pickAttachments(files)
            }}
          />
        )}

        {composeOpen && (
          <div className="thread-actions">
            {ATTACHMENTS_ENABLED && (
              <AttachmentPicker onPick={(files) => void pickAttachments(files)} disabled={busy > 0} />
            )}

            <div className="thread-to-wrap">
              <button
                type="button"
                className={`thread-to-btn${to !== undefined ? ' set' : ''}`}
                onClick={() => setToOpen((v) => !v)}
                onBlur={() => setTimeout(() => setToOpen(false), 150)}
              >
                <Icon name="forward" size={13} />
                {to === undefined ? 'către…' : to === null ? 'către Nimeni' : `către ${assignees.find((a) => a.id === to)?.name ?? '?'}`}
              </button>
              {toOpen && (
                <div className="dep-dropdown thread-to-menu">
                  <button
                    type="button"
                    className="dep-dd-item"
                    onMouseDown={(e) => e.preventDefault()}
                    onClick={() => { setTo(null); setToOpen(false) }}
                  >
                    <span className="dep-dd-title">
                      Nimănui
                      <span className="thread-to-sub">rămâne la creator</span>
                    </span>
                  </button>
                  {assigneeOptions.length === 0 && <div className="dep-dd-empty">Niciun coleg încă.</div>}
                  {assigneeOptions.map((o) => (
                    <button
                      key={o.kind === 'assignee' ? o.id : `member:${o.userId}`}
                      type="button"
                      className="dep-dd-item"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => void selectTo(o)}
                      disabled={o.kind === 'member' && linkingTo}
                    >
                      <span className="dep-dd-title">{o.name}{o.mine ? ' (eu)' : ''}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <span className="thread-hint">Enter trimite</span>
            <button type="button" className="thread-send-btn" disabled={!canSubmit} onClick={() => void send()}>
              {sending ? 'Se trimite…' : to !== undefined ? 'Trimite și pasează' : 'Trimite'}
            </button>
          </div>
        )}
      </div>
      )}

      {sendError && <div className="banner thread-send-error">{sendError}</div>}
      </>, foot)}

      {lightbox && (() => {
        const idx = lightbox.images.findIndex((x) => x.id === lightbox.id)
        if (idx < 0) return null
        return (
          <Lightbox
            items={lightbox.images}
            index={idx}
            urlFor={(a) => (broken.has(a.path) ? undefined : urls[a.path])}
            canDelete={false}
            onIndex={(i) => setLightbox({ images: lightbox.images, id: lightbox.images[i]?.id ?? lightbox.id })}
            onClose={() => setLightbox(null)}
            onError={setAttMessage}
          />
        )
      })()}
    </div>
  )
}
