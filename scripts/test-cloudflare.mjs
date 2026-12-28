// Aplicația construită, peste serverul local (wrangler pages dev), în Chromium.
//   TRIAL_EMAIL=… TRIAL_PASSWORD=… node scripts/test-cloudflare.mjs [director capturi]
import { chromium } from 'playwright'
const BASE = process.env.TRIAL_URL || 'http://localhost:8791'
const shots = process.argv[2]
let bad = 0
const ok = (n, c, x = '') => { if (!c) bad++; console.log(`${c ? 'ok  ' : 'PICĂ'} ${n}${x ? ` — ${x}` : ''}`) }
const b = await chromium.launch()
const errors = []; const slow = []; const foreign = new Set()
async function open(viewport, name) {
  const ctx = await b.newContext({ viewport, serviceWorkers: 'block', locale: 'ro-RO', timezoneId: 'Europe/Bucharest' })
  // O sesiune Supabase veche nu are voie să încurce logarea.
  await ctx.addInitScript(() => { if (!sessionStorage.getItem('x')) { sessionStorage.setItem('x', '1'); localStorage.setItem('sb-vechi-auth-token', '{"access_token":"mort"}') } })
  const p = await ctx.newPage()
  p.on('response', (r) => { const u = new URL(r.url()); if (u.origin !== BASE && u.protocol.startsWith('http')) foreign.add(u.host); if (r.status() >= 400) errors.push(`${name} ${r.status()} ${r.request().method()} ${u.pathname}${u.search.slice(0, 120)}`) })
  p.on('requestfinished', (r) => { const t = r.timing(); if (t.responseEnd > 1000) slow.push(`${Math.round(t.responseEnd)}ms ${new URL(r.url()).pathname}`) })
  p.on('pageerror', (e) => errors.push(`${name} JS ${e.message}`))
  await p.goto(BASE)
  await p.locator('input[type=email]').fill(process.env.TRIAL_EMAIL)
  await p.locator('input[type=password]').fill(process.env.TRIAL_PASSWORD)
  await p.locator('button[type=submit]').click()
  await p.locator('main').waitFor({ timeout: 15000 })
  await p.waitForTimeout(2500)
  return p
}
const token = (p) => p.evaluate(() => { const k = Object.keys(localStorage).filter((x) => /^sb-.+-auth-token$/.test(x)); return { keys: k, t: JSON.parse(localStorage.getItem(k[0])).access_token } })
try {
  const p = await open({ width: 1400, height: 900 }, 'desktop')
  const s = await token(p)
  ok('logare; sesiunea veche a dispărut', s.keys.length === 1 && s.keys[0] !== 'sb-vechi-auth-token')
  if (shots) await p.screenshot({ path: `${shots}/azi.png` })
  const api = (path) => p.evaluate(async ([u, t]) => (await fetch(u, { headers: { Authorization: `Bearer ${t}`, apikey: 'x' } })).json(), [path, s.t])
  const all = await api('/rest/v1/issues?select=id,title&done=is.false&project_id=eq.h&limit=1')
  const withFile = (await api('/rest/v1/attachments?select=issue_id,filename,content_type&limit=200')).find((a) => a.content_type.startsWith('image/'))
  await p.goto(`${BASE}/project/h`); await p.waitForTimeout(1500)
  ok('proiectul Horizontal are tichete', (await p.locator('main').innerText()).length > 200)
  if (shots) await p.screenshot({ path: `${shots}/horizontal.png` })
  await p.goto(`${BASE}/${all[0].id}`); await p.waitForTimeout(1500)
  const vals = await p.locator('textarea, input').evaluateAll((els) => els.map((e) => e.value))
  ok('un tichet deschis din link își arată titlul', vals.includes(all[0].title) || (await p.locator('body').innerText()).includes(all[0].title), all[0].id)
  await p.goto(`${BASE}/${withFile.issue_id}`); await p.waitForTimeout(2500)
  const imgs = await p.locator('img').evaluateAll((els) => els.filter((e) => e.src.includes('/storage/')).map((e) => e.naturalWidth))
  ok('imaginea atașată se încarcă', imgs.length > 0 && imgs.every((w) => w > 0), `${withFile.issue_id}: ${imgs.length}`)
  if (shots) await p.screenshot({ path: `${shots}/tichet.png` })
  const m = await open({ width: 390, height: 844 }, 'telefon')
  ok('pe telefon se încarcă', (await m.locator('main').innerText()).length > 50)
  if (shots) await m.screenshot({ path: `${shots}/telefon.png` })
} catch (e) { ok('rularea', false, e.message.split('\n')[0]) }
ok('nicio cerere în afara serverului propriu', [...foreign].filter((h) => !/fonts\.(googleapis|gstatic)\.com/.test(h)).length === 0, [...foreign].join(', '))
ok('nicio eroare', errors.length === 0, [...new Set(errors)].slice(0, 15).join('\n     '))
ok('nicio cerere peste o secundă', slow.length === 0, slow.slice(0, 8).join(', '))
await b.close(); process.exitCode = bad ? 1 : 0
