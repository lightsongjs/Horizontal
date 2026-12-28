// Aplicația reală, cu aceleași sarcini ca macheta; numără câte se văd întregi.
//   VITE_DATA_SOURCE=local VITE_SUPABASE_URL= VITE_SUPABASE_ANON_KEY= npx vite --port 5377
import { chromium } from 'playwright'
import { readFileSync } from 'node:fs'
const D = JSON.parse(readFileSync(new URL('../cer-dens/date.json', import.meta.url)))
const OUT = new URL('./acum/', import.meta.url).pathname, BASE = 'http://localhost:5377'
const at = (d, h = 9) => new Date(2026, 11, 22 + d, Math.floor(h), h % 1 * 60).toISOString()
const P = [['hz', 'Horizontal', 'H', '#F2600C'], ['tur', 'Aplicație Turism', 'TUR', '#0E9F8E'], ['casa', 'Casă', 'CAS', '#E5397F'], ['mate', 'Mate cu Sens', 'MS', '#8B55D6']]
const projects = P.map(([id, name, prefix, accent]) => ({ id, name, prefix, accent, type: 'personal', description: '', currentWave: 1 }))
const waves = projects.flatMap((p) => p.id === 'tur' ? [[1, 'I', 'Lansare'], [2, 'II', 'Panou și useri'], [3, 'III', 'Finisaje']].map(([number, name, label]) => ({ projectId: p.id, number, name, label, position: number })) : [{ projectId: p.id, number: 1, name: 'I', label: 'Backlog', position: 1 }])
const id = (p, n) => `${P.find((x) => x[0] === p)[2]}-${String(n + 1).padStart(2, '0')}`
const mk = (x, p, n) => ({ id: id(p, n), projectId: p, title: x.t, desc: '', theme: '', wave: 1, deps: (x.d ?? []).map((k) => id('tur', k)), done: !!x.done, selectors: [], scenarios: [], assigneeId: null, createdBy: null, createdAt: '2026-12-10T08:00:00.000Z', urgent: !!x.u, dueAt: x.l ? at(-x.l) : x.h ? at(0, x.h) : x.z ? at(0) : null, allDay: !x.h, remindAt: null, rrule: null, pingEvery: null, pinnedAt: null })
const issues = [...D.proiect.map((x, n) => mk(x, 'tur', n)), ...D.rest.map((x, n) => mk(x, x.p, n))]
const L = 'Baza de date și conturile, înainte de orice ecran. Fiecare om vede **doar excursiile în care e invitat**.\n\n- [x] proiect nou în regiunea Frankfurt\n- [ ] politici de acces pe fiecare tabel\n- [ ] test cu două conturi'
const T = issues.find((x) => x.id === 'TUR-04'); Object.assign(T, { desc: L, assigneeId: 'eu', theme: 'acces' })
const ev = (n, authorId, d, h, body, x = {}) => ({ id: 'e' + n, issueId: 'TUR-04', projectId: 'tur', kind: 'comment', authorId, body, handoffFrom: null, handoffTo: null, createdAt: at(d, h), editedAt: null, ...x })
const events = [ev(1, 'ana', -1, 16.5, 'Am pus în document lista cu cine ce poate vedea. Ghizii trebuie să vadă și telefoanele participanților.'), ev(2, 'local', -1, 17, 'Mulțumesc, am citit. Ghizii văd telefoanele, participanții nu.'), ev(3, 'mihai', -1, 17.5, 'Atenție la conturile vechi, au rămas două de test în proiect.'), ev(4, 'ana', 0, 9, '', { kind: 'handoff', handoffFrom: 'ana', handoffTo: 'eu' }), ev(5, 'ana', 0, 9, 'Participantul poate vedea lista celorlalți? Eu aș zice că da, dar fără telefoane. Îmi confirmi până la prânz?')]
const db = { projects, waves, themes: [{ id: 'acces', projectId: 'tur', name: 'Conturi și acces', position: 1 }], issues, assignees: [{ id: 'eu', name: 'Ionuț', userId: 'local' }, { id: 'ana', name: 'Ana', userId: 'ana' }, { id: 'mihai', name: 'Mihai', userId: 'mihai' }], obstacles: [], obstacleLinks: [], events, seen: {}, pins: [], filters: [], trash: [] }
const b = await chromium.launch()
await Promise.all([[true, 'dark'], [false, 'dark']].map(async ([narrow, theme]) => {
  const c = await b.newContext({ viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: 1.5, hasTouch: narrow, isMobile: narrow })
  await c.addInitScript(([db, theme]) => { if (!localStorage.getItem('horizontal:v2')) localStorage.setItem('horizontal:v2', JSON.stringify(db)); localStorage.setItem('horizontal-theme', theme) }, [db, theme])
  const p = await c.newPage(); p.setDefaultTimeout(6000); await p.clock.setFixedTime(new Date('2026-12-22T09:40:00'))
  const shot = async (n) => { await p.waitForTimeout(500); await p.screenshot({ path: `${OUT}${narrow ? 'tel' : 'desk'}-${n}.jpg`, type: 'jpeg', quality: 84 }) }
  const pas = async (n, f) => { try { await f(); await shot(n) } catch (e) { console.log('sar', narrow, n, e.message.split('\n')[0]) } }
  const open = () => p.locator('.task-row', { hasText: 'Cont Supabase' }).first().locator('.task-title, .tr-title, b, span').first().click()
  await p.goto(BASE); await p.locator('.task-row').first().waitFor()
  await pas('tichet', async () => { await p.locator('.task-row', { hasText: 'Cont Supabase' }).first().click({ position: { x: 150, y: 16 } }); await p.locator('.thread-events').first().waitFor() })
  await pas('tichet-jos', async () => { await p.locator('.thread-compose').first().scrollIntoViewIfNeeded(); await p.locator('.thread-textarea').first().click() })
  if (!narrow) {
    await pas('plus', async () => { await p.locator('[aria-label="Adaugă proprietate"]').first().click() })
    await p.keyboard.press('Escape')
    await pas('data', async () => { await p.locator('[data-chip]').first().click() })
    await p.keyboard.press('Escape')
    await pas('deps', async () => { await p.locator('.dep-tabs button, .dep-tab').first().click() })
    await p.goto(BASE); await p.locator('.task-row').first().waitFor()
    await pas('adauga', async () => { await p.keyboard.press('c'); await p.keyboard.type('Sună la hotel mâine la 9') })
  } else {
    await p.goto(BASE); await p.locator('.task-row').first().waitFor()
    await pas('adauga', async () => { await p.locator('.fab:visible').first().click(); await p.keyboard.type('Sună la hotel mâine la 9') })
    await p.goto(BASE + '/TUR-04'); await p.waitForTimeout(900)
    await pas('complet', async () => { await p.locator('[aria-label*="ormular"]:visible, [aria-label*="Mai multe"]:visible, .qs-more:visible').first().click() })
  }
}))
await b.close()
