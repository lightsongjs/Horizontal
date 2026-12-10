import { app, BrowserWindow, globalShortcut, ipcMain, Menu, powerMonitor, screen, shell, Tray, type WebContents } from 'electron'
import * as path from 'node:path'
import { parseReminders, planReminders, type Reminder } from './scheduler'
import { createNotifier, type Notifier, type NotifyAction } from './notify'
import { exportAppService } from './dbusService'
import { createWinNotifier } from './notifyWin'
import { IDLE_LIMIT_MS, isActive, PRESENCE_TICK_MS, readActive } from './presence'

const START_URL = process.env.HORIZONTAL_URL ?? 'https://horizontal-dyx.pages.dev'
const ORIGIN = new URL(START_URL).origin
// `--quick-add` = rezerva scurtăturii cu aplicația oprită: omul a cerut bara,
// nu fereastra principală (care pornește ascunsă și se încarcă în spate).
const HIDDEN = process.argv.includes('--hidden') || process.argv.includes('--quick-add')
// Windows: fără D-Bus, gsettings și Mutter. Scurtăturile vin din `globalShortcut`,
// notificările din toast-ul Electron, „la laptop” din `powerMonitor`. Pe Linux
// rămâne tot ce era (GNOME, D-Bus) — ramura de Windows nu atinge drumul ăla.
const WIN = process.platform === 'win32'
const APP_ID = 'ro.horizontal.app' // = `build.appId`: AUMID-ul scurtăturii NSIS, fără el toast-urile n-au butoane

// Limba Chromium-ului, înainte de `ready`: câmpurile native de dată/oră din bară
// își iau formatul din ea, iar fără asta arătau ll/zz/aaaa (10/04/2026) lângă
// jetonul din aplicație, care scrie zz.ll.aaaa.
app.commandLine.appendSwitch('lang', 'ro-RO')

let mainWin: BrowserWindow | null = null
let barWin: BrowserWindow | null = null
let quitting = false
let notifier: Notifier | null = null

// Pe Wayland, iconița din dash vine din lansator (`horizontal.desktop` + app_id);
// iconița ferestrei acoperă restul (comutatorul de ferestre, X11, rularea din repo).
const WINDOW_ICON = path.join(__dirname, '..', 'assets', 'icon.png')

const webPreferences = () => ({
  preload: path.join(__dirname, 'preload.js'),
  contextIsolation: true,
  nodeIntegration: false,
  sandbox: true,
  additionalArguments: [`--hz-origin=${ORIGIN}`, `--hz-version=${app.getVersion()}`],
})

/**
 * Doar scheme inofensive: pagina arată linkuri din comentarii scrise de oameni,
 * iar `openExternal` pe `file:`, `smb:` sau un handler înregistrat ar rula altceva.
 */
function openSafely(url: string) {
  try {
    if (['http:', 'https:', 'mailto:'].includes(new URL(url).protocol)) void shell.openExternal(url)
  } catch { /* URL invalid: ignorat */ }
}

/** Orice altă origine pleacă în browserul sistemului; fereastra rămâne Horizontal. */
function guard(wc: WebContents) {
  wc.on('will-navigate', (e, url) => {
    if (new URL(url).origin !== ORIGIN) { e.preventDefault(); openSafely(url) }
  })
  wc.setWindowOpenHandler(({ url }) => { openSafely(url); return { action: 'deny' } })
}

const failed = new WeakSet<WebContents>()

/**
 * Încărcare care se reface singură. La pornirea sesiunii rețeaua poate să nu fie
 * gata: bara primea `ERR_FAILED` la 07:39 (2026-11-06) și rămânea albă toată
 * ziua, pentru că nimeni nu mai chema `loadURL`. Reîncercăm la 5 s cât eșuează,
 * iar `showBar` reîncarcă pe loc o bară picată.
 */
function load(wc: WebContents, url: string) {
  wc.on('did-fail-load', (_e, code, _desc, _url, isMainFrame) => {
    if (!isMainFrame || code === -3) return // -3 = ERR_ABORTED: o navigare nouă a luat locul
    failed.add(wc)
    setTimeout(() => { if (!wc.isDestroyed() && failed.has(wc)) void wc.loadURL(url) }, 5000)
  })
  wc.on('did-finish-load', () => failed.delete(wc))
  void wc.loadURL(url)
}

function createMain() {
  mainWin = new BrowserWindow({ width: 1400, height: 900, show: false, title: 'Horizontal', icon: WINDOW_ICON, autoHideMenuBar: true, webPreferences: webPreferences() })
  guard(mainWin.webContents)
  load(mainWin.webContents, START_URL)
  // Închiderea ascunde: fereastra principală e cea care știe mementourile, deci
  // trebuie să rămână încărcată. Ieșirea reală: meniul (Alt → File → Quit, Ctrl+Q).
  mainWin.on('close', (e) => { if (!quitting) { e.preventDefault(); mainWin?.hide() } })
  newWindowKey(mainWin.webContents)
  if (!HIDDEN) mainWin.once('ready-to-show', () => mainWin?.show())
}

/**
 * Ctrl+Shift+N: încă o fereastră Horizontal, pe ruta celei din care ai apăsat —
 * de mutat pe alt ecran (H-16; split-ul rămâne, dar nu se mai investește în el).
 * Prinsă aici, nu în pagină: fără punte nouă și fără APK/site de aliniat.
 * Clona se închide de-adevăratelea și nu știe mementourile (puntea le primește
 * doar de la fereastra principală).
 */
function newWindowKey(wc: WebContents) {
  wc.on('before-input-event', (e, input) => {
    if (input.type !== 'keyDown' || !input.control || !input.shift || input.alt || input.key.toLowerCase() !== 'n') return
    e.preventDefault()
    const url = wc.getURL()
    createClone(url && new URL(url).origin === ORIGIN ? url : START_URL)
  })
}

function createClone(url: string) {
  const win = new BrowserWindow({ width: 1200, height: 850, show: false, title: 'Horizontal', icon: WINDOW_ICON, autoHideMenuBar: true, webPreferences: webPreferences() })
  guard(win.webContents)
  newWindowKey(win.webContents)
  load(win.webContents, url)
  win.once('ready-to-show', () => win.show())
}

function createBar() {
  // Creată o dată și refolosită: proba de focus (2026-10-02) a arătat că pe
  // GNOME Wayland `show()` + `focus()` pe aceeași fereastră primește tastatura
  // din prima. Pe Wayland poziția o alege compozitorul (centrat).
  barWin = new BrowserWindow({
    width: 720, height: 96, show: false, frame: false, resizable: false,
    alwaysOnTop: true, skipTaskbar: true, center: true, title: 'Horizontal — captură', icon: WINDOW_ICON,
    webPreferences: webPreferences(),
  })
  guard(barWin.webContents)
  load(barWin.webContents, `${START_URL}/quick-add`)
  // Pierderea focusului ascunde — dar nu imediat: popup-ul unui `<select>` sau
  // al calendarului / ceasului din panoul datei ia focusul o clipă. Ascundem
  // doar dacă, după o pauză, fereastra chiar nu l-a primit înapoi.
  barWin.on('blur', () => setTimeout(() => { if (barWin && !barWin.isFocused()) barWin.hide() }, 150))
}

function showBar() {
  if (!barWin || barWin.isDestroyed()) createBar()
  const win = barWin!
  if (failed.has(win.webContents)) void win.webContents.loadURL(`${START_URL}/quick-add`)
  // `showInactive`, nu `show()` + `focus()`: pe Wayland Chromium cere focusul
  // cu un token xdg-activation făcut din propria suprafață — fără focus, deci
  // invalid —, iar scurtătura GNOME nu dă niciunul. Mutter răspundea
  // „Horizontal is ready” și bara stătea fără tastatură. Fără cerere, mutter
  // dă singur focusul unei ferestre noi (Chromium refă suprafața la fiecare
  // `show`) și o pune pe ecranul cu mouse-ul.
  if (WIN) {
    // Pe Windows nu e compozitor care s-o centreze pe ecranul cu mouse-ul și
    // nici token de activare: procesul tocmai a primit tasta (globalShortcut),
    // deci are voie să-și aducă fereastra în față cu `show()` + `focus()`.
    const { workArea: a } = screen.getDisplayNearestPoint(screen.getCursorScreenPoint())
    const [w, h] = win.getSize()
    win.setPosition(Math.round(a.x + (a.width - w) / 2), Math.round(a.y + (a.height - h) / 3))
    win.show()
    win.focus()
    win.webContents.focus()
    return
  }
  if (win.isVisible() && !win.isFocused()) win.hide()
  win.showInactive()
  win.webContents.focus()
}

function showMain() {
  if (!mainWin || mainWin.isDestroyed()) createMain()
  const win = mainWin!
  // Același motiv ca la bară (`showBar`): scurtătura GNOME nu dă token xdg-activation,
  // deci `focus()` pe o fereastră acoperită nu făcea nimic. Ascunsă și arătată
  // din nou, e o suprafață nouă, iar mutter o aduce singur în față.
  const maximized = win.isMaximized()
  if (win.isMinimized()) win.restore()
  if (WIN) {
    win.show()
    win.focus()
    win.webContents.focus()
    return
  }
  if (win.isVisible() && !win.isFocused()) win.hide()
  win.showInactive()
  if (maximized && !win.isMaximized()) win.maximize()
  win.webContents.focus()
}

/** Alt+Shift+H: a doua apăsare, cu fereastra în față, o ascunde (ca X-ul). */
function toggleMain() {
  if (mainWin && !mainWin.isDestroyed() && mainWin.isVisible() && !mainWin.isMinimized() && mainWin.isFocused()) mainWin.hide()
  else showMain()
}

// ── Mementourile ────────────────────────────────────────────────────────────
const timers = new Map<string, NodeJS.Timeout>()
const fired = new Set<string>()
let reminders: Reminder[] = []

/**
 * De la zero de fiecare dată: lista e mică (24 h), iar un singur drum de
 * planificare înseamnă că o listă nouă, un timer ajuns la termen și trezirea
 * din somn aplică exact aceeași regulă.
 */
function reschedule() {
  for (const t of timers.values()) clearTimeout(t)
  timers.clear()
  if (!notifier) return
  const plan = planReminders(reminders, Date.now(), fired, notifier.shownKeys())
  for (const key of plan.close) void notifier.close(key)
  for (const r of plan.fireNow) { fired.add(r.key); void notifier.show(r).catch((e) => console.error('notificare', e)) }
  for (const { reminder, delayMs } of plan.arm) {
    timers.set(reminder.key, setTimeout(reschedule, delayMs))
  }
}

// Obiectul întreg, nu `{action, id}` reconstruit: `minutes` (15/30) ar dispărea
// pe drum, iar pagina ar amâna cu valoarea implicită a web-ului.
function onNotifyAction(a: NotifyAction) {
  if (a.action === 'open') showMain()
  mainWin?.webContents.send('hz:reminder-action', a)
}

/**
 * Windows: scurtăturile globale (pe Linux sunt ale GNOME, prin gsettings), pornirea
 * la login și o iconiță în zona de notificare — singura ușă spre „Ieșire”, fiindcă
 * X ascunde fereastra.
 */
let tray: Tray | null = null
function setupWindows() {
  if (!globalShortcut.register('CommandOrControl+Shift+A', showBar)) console.error('Ctrl+Shift+A e luată de alt program')
  if (!globalShortcut.register('Alt+Shift+H', toggleMain)) console.error('Alt+Shift+H e luată de alt program')
  // Doar aplicația instalată: `npm start` din repo n-are ce căuta la login.
  if (app.isPackaged) app.setLoginItemSettings({ openAtLogin: true, args: ['--hidden'] })
  tray = new Tray(WINDOW_ICON)
  tray.setToolTip('Horizontal')
  tray.setContextMenu(Menu.buildFromTemplate([
    { label: 'Deschide (Alt+Shift+H)', click: showMain },
    { label: 'Captură (Ctrl+Shift+A)', click: showBar },
    { type: 'separator' },
    { label: 'Ieșire', click: () => app.quit() },
  ]))
  tray.on('click', showMain)
}

/** Windows: `getSystemIdleTime` vede intrarea (pe Wayland nu), iar starea spune și blocarea. */
async function readActiveWin(): Promise<boolean> {
  const idleMs = powerMonitor.getSystemIdleTime() * 1000
  return isActive(idleMs, powerMonitor.getSystemIdleState(Math.ceil(IDLE_LIMIT_MS / 1000)) === 'locked')
}

function start() {
  if (WIN) app.setAppUserModelId(APP_ID)
  app.on('second-instance', (_e, argv) => (argv.includes('--quick-add') ? showBar() : showMain()))
  app.on('before-quit', () => { quitting = true })
  app.on('will-quit', () => globalShortcut.unregisterAll())
  app.on('window-all-closed', () => { /* rezident: nu iese când se ascund ferestrele */ })

  void app.whenReady().then(async () => {
    createMain()
    createBar()
    if (process.argv.includes('--quick-add')) mainWin!.webContents.once('did-finish-load', showBar)

    ipcMain.on('hz:set-reminders', (e, list) => {
      if (e.sender !== mainWin?.webContents) return // doar fereastra principală știe lista
      reminders = parseReminders(list)
      reschedule()
    })
    // Butonul din bara laterală (puntea `newWindow`): pe ruta ferestrei care cere, nu a barei.
    ipcMain.on('hz:new-window', (e) => {
      if (e.sender === barWin?.webContents) return
      const url = e.sender.getURL()
      createClone(url && new URL(url).origin === ORIGIN ? url : START_URL)
    })
    ipcMain.on('hz:hide-bar', (e) => { if (e.sender === barWin?.webContents) barWin?.hide() })
    // Bara își cere înălțimea conținutului: ~96px goală, mai mult cu descrierea
    // (Tab) sau panoul datei. Limitată: o pagină stricată n-are voie să întindă
    // fereastra peste ecran, nici s-o strângă sub un rând (90). `setResizable`
    // în jurul lui `setContentSize`: pe GTK o fereastră non-resizable poate
    // ignora mărimea.
    ipcMain.on('hz:resize-bar', (e, height) => {
      if (!barWin || barWin.isDestroyed() || e.sender !== barWin.webContents) return
      const h = Math.round(Number(height))
      if (!Number.isFinite(h)) return
      const clamped = Math.min(420, Math.max(90, h))
      if (barWin.getContentSize()[1] === clamped) return
      barWin.setResizable(true)
      barWin.setContentSize(720, clamped)
      barWin.setResizable(false)
    })

    if (WIN) {
      setupWindows()
      notifier = createWinNotifier(onNotifyAction, WINDOW_ICON)
    } else {
      try { notifier = await createNotifier(onNotifyAction) } catch (e) { console.error('D-Bus Notifications indisponibil', e) }
      try { await exportAppService({ quickAdd: showBar, show: showMain, toggle: toggleMain, quit: () => app.quit() }) } catch (e) { console.error('D-Bus ro.horizontal.App', e) }
    }

    powerMonitor.on('resume', reschedule)
    // Fereastra principală stă ascunsă, deci n-are `visibilitychange`: după somn
    // îi cerem noi să-și aducă datele, altfel mementourile rămân cele de dinainte.
    powerMonitor.on('resume', () => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('hz:resync') })
    powerMonitor.on('unlock-screen', reschedule)
    reschedule()

    // „Omul e la laptop" → pagina (care are sesiunea) o scrie în bază, iar
    // telefonul își amână mementoul cu 30 s. Bătaia vine din procesul principal:
    // timerele ferestrei ascunse sunt sugrumate.
    const presence = () => void (WIN ? readActiveWin() : readActive()).then((active) => {
      if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('hz:presence', active)
    })
    setInterval(presence, PRESENCE_TICK_MS)
    powerMonitor.on('resume', presence)
    powerMonitor.on('suspend', () => { if (mainWin && !mainWin.isDestroyed()) mainWin.webContents.send('hz:presence', false) })
    presence()
  })
}

if (!app.requestSingleInstanceLock()) app.quit()
else start()
