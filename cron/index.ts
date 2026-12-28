// Workerul cu ceas: Pages nu poate rula nimic programat. Aceeași bază, aceleași fișiere.
import type { Env } from '../server/core'
import { rollSeries, sendReminders } from '../server/reminders'
import { purge } from '../server/storage'

export default {
  async scheduled(c, env) {
    const now = c.scheduledTime
    // Pași independenți: o serie stricată nu oprește mementourile.
    for (const [name, step] of [['serii', () => rollSeries(env, now)], ['mementouri', () => sendReminders(env, now)]] as const) {
      try { await step() } catch (e) { console.error(`${name}: ${String(e)}`) }
    }
    const d = new Date(now)
    if (d.getUTCHours() === 3 && d.getUTCMinutes() === 17) await purge(env)
  },
} satisfies ExportedHandler<Env>
