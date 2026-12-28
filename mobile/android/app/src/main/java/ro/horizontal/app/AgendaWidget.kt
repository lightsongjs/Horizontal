package ro.horizontal.app

import android.app.PendingIntent
import android.appwidget.AppWidgetManager
import android.appwidget.AppWidgetProvider
import android.content.ComponentName
import android.content.Context
import android.content.Intent
import android.content.res.ColorStateList
import android.content.res.Configuration
import android.graphics.Color
import android.os.Build
import android.util.SizeF
import android.view.View
import android.widget.RemoteViews
import androidx.annotation.RequiresApi
import androidx.core.content.ContextCompat
import androidx.core.graphics.ColorUtils
import ro.horizontal.app.core.*
import java.time.ZoneId

/**
 * Agenda: restanțe + 7 zile (fixatele lor sus), desenate ca pagina „Azi" de pe telefon (`design/things/index.html`).
 * Desenul e o funcție de `PlanStore` — nicio stare proprie. Două forme, alese de
 * launcher după mărime (API 31, fără rundă prin aplicație): 4×4 și compactul 4×2.
 */
class AgendaWidget : AppWidgetProvider() {
    override fun onUpdate(ctx: Context, mgr: AppWidgetManager, ids: IntArray) { Widgets.refresh(ctx) }

    override fun onReceive(ctx: Context, intent: Intent) {
        when (intent.action) {
            ACTION_REFRESH -> { SyncWorker.now(ctx); Widgets.refresh(ctx) }
            ACTION_MIDNIGHT -> Widgets.refresh(ctx)
            else -> super.onReceive(ctx, intent)
        }
    }

    companion object {
        const val ACTION_REFRESH = "ro.horizontal.app.WIDGET_REFRESH"
        const val ACTION_MIDNIGHT = "ro.horizontal.app.WIDGET_MIDNIGHT"

        /**
         * Compactul în colecție are un plafon: fiecare formă își poartă propria listă
         * de rânduri prin binder (limita de ~1 MB a tranzacției), iar 4×2 arată oricum
         * câteva rânduri. 4×4 le ține pe toate (`AGENDA_LIMIT`).
         */
        private const val COMPACT_LIMIT = 60

        /** Pragul dintre forme: sub ~240dp înălțime nu încap antetul cu dată și rândurile pe două linii. */
        private val COMPACT_SIZE = SizeF(180f, 110f)
        private val FULL_SIZE = SizeF(180f, 240f)

        /** Agenda văzută de widget — și de notificarea din bară (`Shade`), ca numărul să fie același. */
        fun stateOf(s: PlanStore.State, now: Long, zone: ZoneId): AgendaState =
            agendaState(s.agendaPage, s.agendaNative, s.queue, now, zone, s.agendaHeld,
                createsAsAgenda(s.creates, maxOf(s.agendaPage?.readAt ?: 0, s.agendaNative?.readAt ?: 0)), s.edits)

        fun render(ctx: Context, s: PlanStore.State, now: Long = System.currentTimeMillis()): RemoteViews {
            val zone = ZoneId.systemDefault()
            val state = stateOf(s, now, zone)
            val full = build(ctx, state, now, zone, compact = false)
            if (Build.VERSION.SDK_INT < 31) return full
            return RemoteViews(mapOf(COMPACT_SIZE to build(ctx, state, now, zone, compact = true), FULL_SIZE to full))
        }

        private fun build(ctx: Context, state: AgendaState, now: Long, zone: ZoneId, compact: Boolean): RemoteViews {
            val v = RemoteViews(ctx.packageName, if (compact) R.layout.widget_agenda_compact else R.layout.widget_agenda)
            v.setOnClickPendingIntent(R.id.w_brand, Widgets.openApp(ctx))
            v.setOnClickPendingIntent(R.id.w_add, Widgets.quick(ctx))
            if (!compact) {
                v.setOnClickPendingIntent(R.id.w_refresh, PendingIntent.getBroadcast(ctx, 1,
                    Intent(ctx, AgendaWidget::class.java).setAction(ACTION_REFRESH), PendingIntent.FLAG_IMMUTABLE))
                v.setTextViewText(R.id.w_sub, todayLine(now, zone))
            }

            val sections = (state as? AgendaState.Ready)?.sections.orEmpty()
            v.setTextViewText(R.id.w_count, todayCount(sections, now, zone).takeIf { it > 0 }?.toString() ?: "")

            // Stările goale: fără date încă (instalare proaspătă) ≠ nimic de făcut.
            val empty: Pair<String, String>? = when {
                state is AgendaState.NoData -> "Încă nu știu task-urile tale" to "Deschide aplicația o dată, ca să apară aici."
                sections.isEmpty() -> "Nimic pe azi" to "Nici în următoarele 7 zile."
                else -> null
            }
            val listVis = if (empty == null) View.VISIBLE else View.GONE
            v.setViewVisibility(R.id.w_list, listVis)
            v.setViewVisibility(R.id.w_fade, listVis)
            v.setViewVisibility(R.id.w_empty, if (empty == null) View.GONE else View.VISIBLE)
            v.setTextViewText(R.id.w_empty_title, empty?.first ?: "")
            v.setTextViewText(R.id.w_empty_sub, empty?.second ?: "")
            if (!compact) {
                val noData = state is AgendaState.NoData
                v.setViewVisibility(R.id.w_empty_icon, if (noData) View.GONE else View.VISIBLE)
                v.setViewVisibility(R.id.w_empty_btn, if (noData) View.VISIBLE else View.GONE)
                v.setOnClickPendingIntent(R.id.w_empty_btn, Widgets.openApp(ctx))
            }
            if (empty != null || Build.VERSION.SDK_INT < 31) return v

            v.setPendingIntentTemplate(R.id.w_list, PendingIntent.getActivity(ctx, 2,
                Intent(ctx, WidgetTapActivity::class.java).addFlags(Intent.FLAG_ACTIVITY_NEW_TASK or Intent.FLAG_ACTIVITY_NO_HISTORY),
                PendingIntent.FLAG_MUTABLE or PendingIntent.FLAG_UPDATE_CURRENT))
            // Trei tipuri de element: cap de grup, rând, „Nimic pe azi".
            val items = RemoteViews.RemoteCollectionItems.Builder().setHasStableIds(true).setViewTypeCount(3)
            var n = 0
            val limit = if (compact) COMPACT_LIMIT else Int.MAX_VALUE
            if (freeToday(sections, now, zone)) {
                items.addItem(FREE_ID, RemoteViews(ctx.packageName, if (compact) R.layout.widget_agenda_free_compact else R.layout.widget_agenda_free))
                n++
            }
            sections.forEachIndexed { i, sec ->
                if (n >= limit) return@forEachIndexed
                val headShown = showsHead(i, sec)
                if (headShown) { items.addItem(-(i + 1).toLong(), head(ctx, sec, compact)); n++ }
                for (it in sec.items) {
                    if (n >= limit) break
                    items.addItem(it.id.hashCode().toLong() shl 8, row(ctx, it, sec.overdue, sec.pinned, now, zone, compact)); n++
                }
            }
            v.setRemoteAdapter(R.id.w_list, items.build())
            return v
        }

        private const val FREE_ID = -1000L

        /** `--ink` din pagină: culoarea proiectului, apropiată de alb (tema închisă) sau de negru (cea deschisă). */
        private fun ink(color: Int, night: Boolean) = ColorUtils.blendARGB(color, if (night) Color.WHITE else Color.BLACK, if (night) 0.22f else 0.24f)

        /*
         * Culorile se trimit ca RESURSE (`setColor`), nu ca valori: le rezolvă launcher-ul, deci
         * widget-ul trece singur pe tema închisă fără să fie redesenat.
         */
        @RequiresApi(31)
        private fun head(ctx: Context, sec: AgendaSection, compact: Boolean): RemoteViews {
            val h = RemoteViews(ctx.packageName, if (compact) R.layout.widget_agenda_section_compact else R.layout.widget_agenda_section)
            val sh = sectionHead(sec)
            h.setTextViewText(R.id.s_label, sh.label)
            // Explicit la fiecare legare: capetele se refolosesc și ele.
            h.setColor(R.id.s_label, "setTextColor", if (sec.overdue) R.color.w_danger else R.color.w_ink)
            h.setViewVisibility(R.id.s_icon, if (sec.pinned) View.VISIBLE else View.GONE)
            h.setTextViewText(R.id.s_day, sh.day ?: "")
            h.setViewVisibility(R.id.s_day, if (sh.day != null) View.VISIBLE else View.GONE)
            h.setTextViewText(R.id.s_count, if (sh.day == null) sec.items.size.toString() else "")
            h.setViewVisibility(R.id.s_count, if (sh.day == null) View.VISIBLE else View.GONE)
            return h
        }

        @RequiresApi(31)
        private fun row(ctx: Context, it: AgendaItem, sectionOverdue: Boolean, pinned: Boolean, now: Long, zone: ZoneId,
                        compact: Boolean): RemoteViews {
            val r = RemoteViews(ctx.packageName, if (compact) R.layout.widget_agenda_row_compact else R.layout.widget_agenda_row)
            r.setTextViewText(R.id.r_title, it.title)
            // O fixată își spune ziua („Mâine 10:00") și e roșie dacă e restantă, ca `day` de pe `TaskRow`.
            val overdue = if (pinned) isOverdueItem(it, now, zone) else sectionOverdue
            val meta = rowMeta(it, overdue, now, zone, pinned)
            // Tot ce urmează e explicit pe FIECARE rând: lista refolosește rândurile la derulare, iar o
            // culoare sau un semn pus o dată rămânea pe rândul refolosit.
            r.setTextViewText(R.id.r_meta, meta)
            r.setViewVisibility(R.id.r_meta, if (meta.isEmpty()) View.GONE else View.VISIBLE)
            r.setColor(R.id.r_meta, "setTextColor", if (overdue) R.color.w_danger else R.color.w_ink2)
            r.setViewVisibility(R.id.r_urgent, if (it.urgent) View.VISIBLE else View.GONE)
            r.setViewVisibility(R.id.r_repeat, if (it.recurring) View.VISIBLE else View.GONE)
            r.setViewVisibility(R.id.r_bell, if (it.hasReminder) View.VISIBLE else View.GONE)
            // Pătratul e gri; culoarea proiectului apare când e bifat, ca în pagină.
            val accent = accentArgb(it.projectAccent)
            r.setColorStateList(R.id.r_check, "setButtonTintList", checkTint(ctx, accent, night = false), checkTint(ctx, accent, night = true))
            r.setCompoundButtonChecked(R.id.r_check, false)
            if (compact) {
                // Pe o linie numele proiectului nu încape: rămâne punctul în culoarea lui.
                r.setViewVisibility(R.id.r_dot, if (it.project != null && accent != null) View.VISIBLE else View.GONE)
                r.setInt(R.id.r_dot, "setColorFilter", accent ?: 0)
            } else {
                r.setTextViewText(R.id.r_project, it.project ?: "")
                r.setViewVisibility(R.id.r_project, if (it.project != null) View.VISIBLE else View.GONE)
            }
            // Tot ce desenează foaia tichetului în primul cadru, fără să aștepte rețeaua.
            val base = Intent().putExtra(WidgetTapActivity.EXTRA_ID, it.id).putExtra(TicketActivity.EXTRA_TITLE, it.title)
                .putExtra(TicketActivity.EXTRA_DUE, it.dueAt).putExtra(TicketActivity.EXTRA_ALL_DAY, it.allDay)
                .putExtra(TicketActivity.EXTRA_PROJECT, it.project).putExtra(TicketActivity.EXTRA_REMINDER, it.hasReminder)
                .putExtra(TicketActivity.EXTRA_RECURRING, it.recurring)
            r.setOnClickFillInIntent(R.id.r_body, Intent(base).putExtra(WidgetTapActivity.EXTRA_KIND, WidgetTapActivity.KIND_OPEN))
            val done = RemoteViews.RemoteResponse.fromFillInIntent(Intent(base)
                .putExtra(WidgetTapActivity.EXTRA_KIND, WidgetTapActivity.KIND_DONE)
                .putExtra(WidgetTapActivity.EXTRA_DUE, it.dueAt).putExtra(WidgetTapActivity.EXTRA_TITLE, it.title)
                .putExtra(WidgetTapActivity.EXTRA_ALL_DAY, it.allDay))
            r.setOnCheckedChangeResponse(R.id.r_check, done)
            return r
        }

        private fun checkTint(ctx: Context, accent: Int?, night: Boolean): ColorStateList {
            val cfg = Configuration(ctx.resources.configuration).apply {
                uiMode = (uiMode and Configuration.UI_MODE_NIGHT_MASK.inv()) or
                    if (night) Configuration.UI_MODE_NIGHT_YES else Configuration.UI_MODE_NIGHT_NO
            }
            val themed = ctx.createConfigurationContext(cfg)
            val done = accent?.let { ink(it, night) } ?: ContextCompat.getColor(themed, R.color.w_accent)
            return ColorStateList(arrayOf(intArrayOf(android.R.attr.state_checked), intArrayOf()),
                intArrayOf(done, ContextCompat.getColor(themed, R.color.w_box)))
        }

        fun ids(ctx: Context): IntArray = AppWidgetManager.getInstance(ctx).getAppWidgetIds(ComponentName(ctx, AgendaWidget::class.java))
    }
}
