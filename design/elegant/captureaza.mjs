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
const db = { projects, waves, themes: [], issues, assignees: [], obstacles: [], obstacleLinks: [], events: [], seen: {}, pins: [], filters: [], trash: [] }
const b = await chromium.launch()
await Promise.all([[true, 'dark'], [false, 'dark'], [true, 'light'], [false, 'light']].map(async ([narrow, theme]) => {
  const c = await b.newContext({ viewport: narrow ? { width: 390, height: 844 } : { width: 1280, height: 800 }, deviceScaleFactor: 1.5, hasTouch: narrow, isMobile: narrow })
  await c.addInitScript(([db, theme]) => { if (!localStorage.getItem('horizontal:v2')) localStorage.setItem('horizontal:v2', JSON.stringify(db)); localStorage.setItem('horizontal-theme', theme) }, [db, theme])
  const p = await c.newPage(); p.setDefaultTimeout(6000); await p.clock.setFixedTime(new Date('2026-12-22T09:40:00'))
  const shot = async (n) => {
    await p.waitForTimeout(600)
    const k = await p.evaluate(() => { const bar = document.querySelector('.tabbar'), y = bar && bar.offsetHeight ? bar.getBoundingClientRect().top : innerHeight; const r = [...document.querySelectorAll('.list-row')].map((e) => e.getBoundingClientRect()).filter((r) => r.height); return [r.filter((r) => r.bottom <= y + 1).length, r.length, Math.round(r[0].top)] })
    console.log(narrow ? 'telefon' : 'laptop', n, `întregi ${k[0]} din ${k[1]}, primul la ${k[2]}px`); await p.screenshot({ path: `${OUT}${narrow ? 'tel' : 'desk'}-${theme}-${n}.jpg`, type: 'jpeg', quality: 82 })
  }
  await p.goto(BASE); await p.locator('.task-row').first().waitFor(); await shot('azi')
  if (narrow) { await p.locator('header button:visible').first().click(); await p.waitForTimeout(400) }
  await p.locator('button:visible', { hasText: /^Aplicație Turism/ }).first().click()
  await p.locator('.tab:visible', { hasText: 'List' }).first().click(); await shot('proiect')
}))
await b.close()
