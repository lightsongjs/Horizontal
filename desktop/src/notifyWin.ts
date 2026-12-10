import { Notification } from 'electron'
import type { Reminder } from './scheduler'
import type { Notifier, NotifyAction } from './notify'
import { actionForKey, notifyActions } from './notifyActions'

/**
 * Notificările pe Windows: toast-ul din Electron, care pe Windows ARE butoane
 * (pe Linux n-are, de-aia `notify.ts` merge pe D-Bus). Aceleași chei ca pe
 * Linux (`notifyActions`); clicul pe corp = `default` = deschide tichetul.
 * Toast-ul cu butoane cere un AppUserModelID legat de o scurtătură din Start —
 * `app.setAppUserModelId` + instalatorul NSIS, care pune scurtătura.
 * Obiectele stau în `byKey`: fără referință, GC-ul le ia și clicurile se pierd.
 */
export function createWinNotifier(onAction: (a: NotifyAction) => void, icon: string): Notifier {
  const byKey = new Map<string, { n: Notification; id: string }>()

  const closeKey = (key: string) => {
    const hit = byKey.get(key)
    if (!hit) return
    byKey.delete(key)
    hit.n.close()
  }
  const fire = (key: string, actionKey: string) => {
    const hit = byKey.get(key)
    if (!hit) return
    const a = actionForKey(actionKey, hit.id)
    if (a === null) return
    if (a !== 'seen') onAction(a)
    closeKey(key)
  }

  return {
    async show(r: Reminder) {
      if (r.series) {
        for (const [key, hit] of [...byKey]) if (hit.id === r.id && key !== r.key) closeKey(key)
      }
      const pairs: [string, string][] = []
      const flat = notifyActions(r)
      for (let i = 0; i < flat.length; i += 2) pairs.push([flat[i], flat[i + 1]])
      // Un eveniment n-are alt buton decât „Deschide": îl arătăm ca buton, altfel
      // un toast fără expirare și fără butoane e tratat ca unul obișnuit.
      const buttons = pairs.filter(([k]) => k !== 'default')
      const shown = buttons.length ? buttons : pairs
      const n = new Notification({
        title: r.title, body: r.body, icon,
        timeoutType: 'never',
        actions: shown.map(([, text]) => ({ type: 'button' as const, text })),
      })
      n.on('click', () => fire(r.key, 'default'))
      n.on('action', (details, legacyIndex) => {
        const i = typeof details?.actionIndex === 'number' ? details.actionIndex : legacyIndex
        const pair = shown[i]
        if (pair) fire(r.key, pair[0])
      })
      n.on('close', () => { if (byKey.get(r.key)?.n === n) byKey.delete(r.key) })
      byKey.set(r.key, { n, id: r.id })
      n.show()
    },
    async close(key: string) { closeKey(key) },
    shownKeys: () => new Set(byKey.keys()),
  }
}
