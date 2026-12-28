#!/usr/bin/env python3
"""Generează `design/preview.html` — bancul de probă pentru src/styles.css.

De ce există: aplicația cere login în Supabase, iar o schimbare de stil se vede
abia după ce te-ai autentificat și ai navigat până la ecranul potrivit. Bancul
scoate CSS-ul REAL (`../src/styles.css`) peste DOM-ul real al aplicației, într-un
fișier care se deschide direct în browser.

Ecranul „Controale" nu imită un ecran anume: e o galerie cu fiecare clasă care
și-a pierdut chenarul, în starea normală și în cea activă. Acolo se vede dacă un
buton a rămas fără nicio delimitare.

Rulează: python3 design/build-preview.py   (din rădăcina repo-ului)
"""
import io
import json
import os
import re
import sys

ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
ICON_DIR = os.path.join(ROOT, 'node_modules/lucide-react/dist/esm/icons')

# ── Iconițele, scoase din lucide ca bancul să arate exact ce arată aplicația ──
_ALIAS = {'trash-2': 'trash'}


def icon_body(name):
    src = io.open(os.path.join(ICON_DIR, '%s.mjs' % _ALIAS.get(name, name)), encoding='utf-8').read()
    node = src.split('node: [', 1)[1]
    depth, i = 1, 0
    while depth > 0:
        if node[i] == '[':
            depth += 1
        elif node[i] == ']':
            depth -= 1
        i += 1
    parts = re.findall(r'\[\s*"([a-z]+)"\s*,\s*\{(.*?)\}\s*\]', node[:i - 1], re.S)
    return ''.join(
        '<%s %s/>' % (tag, ' '.join('%s="%s"' % (k, v) for k, v in
                                    re.findall(r'([A-Za-z0-9\-]+)\s*:\s*"([^"]*)"', attrs) if k != 'key'))
        for tag, attrs in parts)


_CACHE = {}


def ic(name, size=18, cls=None):
    if name not in _CACHE:
        _CACHE[name] = icon_body(name)
    return ('<svg xmlns="http://www.w3.org/2000/svg" width="%d" height="%d" viewBox="0 0 24 24" '
            'fill="none" stroke="currentColor" stroke-width="1.75" stroke-linecap="round" '
            'stroke-linejoin="round"%s>%s</svg>'
            % (size, size, ' class="%s"' % cls if cls else '', _CACHE[name]))

# ── Descrierea în markdown ───────────────────────────────────────────────────
# Markup static, cu clasele pe care le scot MarkdownView (citit) și
# MarkdownEditor (scris, fără focus: sintaxa inline ascunsă). Nu rula
# CodeMirror pe banc: ce se verifică e CSS-ul, nu comportamentul.
def md_task(on):
    return '<button type="button" class="md-task%s" role="checkbox" aria-checked="%s">%s</button>' % (
        ' on' if on else '', str(on).lower(), ic('check', 13) if on else '')


def md_li(on, text):
    return ('<li class="md-li md-li-task%s">%s<div class="md-li-body"><p>%s</p></div></li>'
            % (' done' if on else '', md_task(on), text))


MD_VIEW = (
    '<div class="md issue-desc">'
    '<h3 class="md-h1">Webhook plăți</h3>'
    '<p>Primim evenimentul de la procesator și îl <strong>validăm semnat</strong>; '
    'câmpul <code class="md-code">stripe-signature</code> e obligatoriu. Vezi '
    '<button type="button" class="md-ref">TUR-04</button> și '
    '<a class="md-link" href="https://exemplu.ro">documentația</a>.</p>'
    '<ul>' + md_li(True, 'Endpoint de test pe staging')
    + md_li(False, 'Verificare semnătură, cu un text destul de lung cât să se rupă pe al doilea rând')
    + md_li(False, 'Reîncercări cu backoff') +
    '<li class="md-li"><div class="md-li-body"><p>Notă simplă, fără căsuță</p></div></li></ul>'
    '<blockquote><p>Nu loga niciodată corpul cererii.</p></blockquote>'
    '<pre class="md-pre"><code>curl -X POST /hooks/pay \\\n  -H "stripe-signature: t=1,v1=abc"</code></pre>'
    '<div class="md-hr" role="separator">⁂</div>'
    '<p>Rămâne de decis ce facem cu plățile parțiale.</p>'
    '</div>')


def md_line(html, cls='', depth=None):
    style = ' style="--md-depth:%d"' % depth if depth is not None else ''
    return '<div class="cm-line%s"%s>%s</div>' % (' ' + cls if cls else '', style, html or '<br>')


def md_task_line(on, html, depth=0):
    """Un rând de căsuță în editor: clasa și adâncimea pe linie (`decorations.ts`)."""
    return md_line(md_task(on) + ('<span class="md-done">%s</span>' % html if on else html),
                   'md-li md-li-task' + (' md-li-done' if on else ''), depth)


def md_editor():
    """Ce randează MarkdownEditor: `.md-editor` > `.cm-editor` (creat de CodeMirror)."""
    lines = (
        md_line('Webhook plăți', 'md-h2')
        + md_line('Validăm <span class="md-strong">semnătura</span> cu <span class="md-code">stripe-signature</span>.')
        + md_task_line(True, 'Endpoint de test pe staging')
        + md_task_line(False, 'Verificare semnătură, cu un text destul de lung cât să se rupă pe al doilea rând')
        + md_task_line(True, 'Subpas bifat', 1)
        + md_line('<span class="md-bullet" aria-hidden="true"></span>Notă simplă', 'md-li md-li-bullet', 0)
        + md_line('<span class="md-num">1.</span>Primul pas', 'md-li md-li-num', 0)
        + md_line('Nu loga corpul cererii.', 'md-quote')
        + md_line('')
    )
    return ('<div class="md-editor"><div class="cm-editor"><div class="cm-scroller">'
            '<div class="cm-content" contenteditable="true" role="textbox">%s</div></div></div></div>' % lines)


def md_field(cls='desc-fixed', style='', after=''):
    """`DescFold` → `DescField`: `.md-field.desc-box` + clasa primită, editorul
    înăuntru, apoi `after` („Arată tot", tot în casetă)."""
    return '<div class="md-field desc-box %s"%s>%s%s</div>' % (cls, ' style="%s"' % style if style else '', md_editor(), after)


MD_FORMAT = ('<div class="md-format" role="toolbar" aria-label="Formatare">%s</div>'
             % ''.join('<button type="button" class="qs-ico" aria-label="%s">%s</button>' % (l, ic(i, 17))
                       for i, l in (('square-check', 'Căsuță'), ('list', 'Listă'),
                                    ('bold', 'Îngroșat'), ('list-indent-increase', 'Indentează'))))

DESCRIERE = (
    '<div class="panel">'
    '<div class="bench-sheet"><div class="bench-label">Citit (MarkdownView)</div>' + MD_VIEW + '</div>'
    '<div class="bench-sheet" style="margin-top:14px"><div class="bench-label">Scris (MarkdownEditor)</div>'
    + md_field('es-desc', 'margin:0;width:100%') + MD_FORMAT + '</div>'
    '<div class="bench-sheet" style="margin-top:14px"><div class="bench-label">Rând cu progres</div>'
    '<button class="list-row task-row"><span class="list-check" role="checkbox" aria-checked="false">'
    + ic('circle', 17) + '</span><span class="t-time">10:00</span><span class="list-title">Webhook plăți</span>'
    '<span class="md-progress">1/3</span><span class="t-tail"><span class="t-proj"><span class="t-dot" '
    'style="background:#6e7bff"></span><span class="t-proj-name">Aplicație Turism</span></span></span></button>'
    '<button class="list-row task-row"><span class="list-check" role="checkbox" aria-checked="false">'
    + ic('circle', 17) + '</span><span class="t-time">11:00</span><span class="list-title">Lansare</span>'
    '<span class="md-progress all">4/4</span><span class="t-tail"><span class="t-proj"><span class="t-dot" '
    'style="background:#6e7bff"></span><span class="t-proj-name">Aplicație Turism</span></span></span></button>'
    '</div></div>')


MD_DESC_FORM = md_field('desc-fixed')
# Panoul: descrierea cât textul (`DescFold`), pliată cu „Arată tot".
MD_DESC_FIT = md_field('desc-fixed desc-fit capped', '--desc-cap:120px',
                       '<button type="button" class="desc-more" aria-expanded="false">' + ic('chevron-down', 15)
                       + '<span>Arată tot</span><span class="desc-more-n">· încă 6 rânduri</span></button>')


def thread_row(kind):
    """`SheetThreadRow` în formular (panou): ultimul eveniment + număr, săgeata în jos."""
    return ('<button type="button" class="es-thread %s"><span class="es-thread-av">AN</span>'
            '<span class="es-thread-tx"><span class="es-thread-who"><span class="es-thread-name">Ana</span>'
            '<span class="es-thread-t">14 min</span>%s</span>'
            '<span class="es-thread-body">Am verificat pe un fișier real: Excel deschide bine cu BOM, '
            'dar LibreOffice cere separatorul la import. Merge așa?</span></span>'
            '<span class="es-thread-n">%s3%s</span></button>'
            % (kind, '<span class="es-thread-new">nou</span>' if kind == 'unread' else '',
               ic('message-circle', 14), ic('chevron-down', 15)))



# ── Bucăți de DOM, cu aceleași clase ca în componente ────────────────────────
def tk(tid, theme, theme_color, title, done=False, urgent=False, deps=None,
       cross=0, due=None, late=False, state='', obst=None):
    cls = ' '.join(x for x in ('tk', state, 'done' if done else '') if x)
    meta = ('<span class="theme-dot" style="background:%s"></span>'
            '<span class="tk-id">%s</span><span class="tk-theme">%s</span>' % (theme_color, tid, theme))
    if urgent:
        meta += '<span class="tk-urgent" title="Urgent">%s</span>' % ic('zap', 13)
    sub = ''
    if deps:
        sub += '<span class="dep">%s %s</span>' % (ic('corner-down-right', 13), deps)
    if cross:
        sub += '<span class="tk-children">+%d din alt val</span>' % cross
    if due:
        d, t = due
        sub += ('<span class="due-chip%s"><span class="dc-date">%s</span>%s%s</span>'
                % (' late' if late else '', d,
                   '<span class="dc-time">%s</span>' % t if t else '',
                   '<span class="t-mark" aria-label="Are memento">%s</span>' % ic('bell', 12)))
    if obst:
        # `.obst-chip.blk` — ObstacleChip.tsx: aceeași informație pe card ȘI pe
        # rând. Icon-ul e rolul „obstacle" din Icon.tsx, care rezolvă la
        # octagon-alert.
        sub += '<span class="obst-chip blk">%s%s</span>' % (ic('octagon-alert', 10), obst)
    return ('<button class="%s" data-title="%s">'
            '<span class="tk-check" role="checkbox" aria-checked="%s">%s</span>'
            '<div class="tk-meta">%s</div><h5>%s</h5>%s</button>'
            % (cls, title, str(done).lower(), ic('circle-check' if done else 'circle', 17),
               meta, title, '<span class="tk-sub">%s</span>' % sub if sub else ''))


def trow(time, title, proj, dot, done=False, late=False, urgent=False, bell=False, allday=False):
    # Bifa = inelul `.ck` în culoarea proiectului, ca în TaskRow.tsx; urgentul
    # e inelul chihlimbar (`.ck.urg`), nu o iconiță în coadă.
    tail = ''
    if bell:
        tail += '<span class="t-mark" aria-label="Are memento">%s</span>' % ic('bell', 12)
    tail += ('<span class="t-proj"><span class="t-dot" style="background:%s"></span>'
             '<span class="t-proj-name">%s</span></span>' % (dot, proj))
    return ('<button class="list-row task-row%s%s">'
            '<span class="list-check" role="checkbox" aria-checked="%s" style="--pc:%s">%s</span>'
            '<span class="t-time%s">%s</span><span class="list-title">%s</span>'
            '<span class="t-tail">%s</span></button>'
            % (' done' if done else '', ' late' if late else '', str(done).lower(), dot,
               ('<span class="ck on">%s</span>' % ic('check', 12)) if done
               else '<span class="ck%s"></span>' % (' urg' if urgent else ''),
               ' allday' if allday else '', time, title, tail))


T = {'email': '#ffb454', 'db': '#3ecf8e', 'auth': '#6e7bff', 'users': '#a06eff', 'expense': '#ff6b6b'}
L = ['var(--layer-0)', 'var(--layer-1)', 'var(--layer-2)', 'var(--layer-3)', 'var(--layer-4)']


def layer(idx, num, title, sub, cards, now=False):
    return ('<div class="layer%s" style="--layer-color: %s">'
            '<div class="layer-head"><div class="layer-num">%s</div>'
            '<div><h4>%s</h4><div class="sub">%s</div></div>%s</div>%s</div>'
            % (' ready' if now else '', L[idx], num, title, sub,
               '<span class="badge-now">Acum</span>' if now else '', cards))


# ═══ ECRANUL „ORDINE" ════════════════════════════════════════════════════════
def wave_band(mode_chips='', more_dot=False):
    """Banda de valuri (WaveTabs.tsx): Notițe · pastile cu eticheta și numărul
    de DESCHISE · „+" · jetoane de mod · „⋯". Eticheta lungă inactivă e tăiată
    (`truncateLabel`), cea activă întreagă."""
    return ('<div class="wave-band"><div class="wb-pills" role="tablist">'
            '<button class="wb-pill wb-scratch" role="tab" title="Notițe">%s<span class="n">3</span></button>'
            '<span class="wb-sep"></span>'
            '<button class="wb-pill on" role="tab"><span class="lb">MVP</span><span class="n">5</span></button>'
            '<button class="wb-pill" role="tab"><span class="lb">Dashboard &amp; use…</span><span class="n">2</span></button>'
            '<button class="wb-pill" role="tab"><span class="lb">Polish</span><span class="n">1</span></button>'
            '<button class="wb-pill" role="tab"><span class="lb">Val IV</span><span class="n">0</span></button>'
            '<button class="wb-pill wb-add" aria-label="Sprint nou">%s</button>%s'
            '</div><span class="wb-more-wrap"><button class="wb-more" aria-label="Vizualizare">%s%s</button></span></div>'
            % (ic('notepad-text', 16), ic('plus', 16), mode_chips, ic('ellipsis', 18),
               '<span class="dot"></span>' if more_dot else ''))


def mode_chip(label):
    return ('<button class="wb-mode"><span>%s</span><span class="x">%s</span></button>'
            % (label, ic('x', 12)))


WAVES = wave_band()

# Poarta valului (WaveGate.tsx): obstacolele deschise ale valului activ, peste
# layere — un obstacol deschis (TUR-B1, blochează) și unul depășit (TUR-B3,
# arhiva „ce am depășit deja").
WAVE_GATE = (
    '<div class="wave-gate"><div class="wave-gate-top">%s'
    '<span class="wave-gate-n">1</span>'
    '<span class="wave-gate-l">obstacol deschis în acest sprint</span>'
    '<span class="wave-gate-c">1 la alții</span></div>'
    '<div class="obst-list">'
    '<button class="obst-row"><span class="obst-row-id">TUR-B1</span>'
    '<span class="obst-row-title">API key provider extern</span>'
    '<span class="obst-row-own">Echipa API</span></button>'
    '<button class="obst-row ok"><span class="obst-row-id">TUR-B3</span>'
    '<span class="obst-row-title">Acces VPN clienți</span>'
    '<span class="obst-row-own">depășit</span></button>'
    '</div></div>' % ic('octagon-alert', 15)
)

ORDINE = WAVES + WAVE_GATE + ''.join([
    layer(0, '1', 'Începe aici', 'Nu depinde de nimic din acest sprint · 1 tichete',
          tk('TUR-01', 'Email', T['email'], 'Adresă email nouă pentru proiect', done=True), now=True),
    layer(1, '2', 'Layer 2', 'Depinde de layer 1 · 2 tichete',
          tk('TUR-02', 'Supabase / DB', T['db'], 'Cont Supabase (DB + Auth)',
             urgent=True, deps='TUR-01', due=('9 sep', '09:30'), state='active')
          + tk('TUR-03', 'Email', T['email'], 'Cont Mailjet (trimitere email)', deps='TUR-01')),
    layer(2, '3', 'Layer 3', 'Depinde de layer 2 · 2 tichete',
          tk('TUR-04', 'Email', T['email'], 'Webhook Supabase → Mailjet (verificare)',
             deps='TUR-02, TUR-03', due=('8 sep', None), late=True, state='blocked')
          # Card `.blocat` — blocat de obstacol, o axă independentă de starea
          # de dependențe: același tichet ar putea fi ȘI „active"/„blocked" pe
          # axa layerelor, ȘI „blocat" pe axa obstacolelor.
          + tk('TUR-05', 'Supabase / DB', T['db'], 'Deploy pe Cloudflare + domeniu',
               deps='TUR-02', cross=1, state='blocat', obst='TUR-B1 · Echipa API')),
    layer(3, '4', 'Layer 4', 'Depinde de layer 3 · 1 tichete',
          tk('TUR-06', 'Auth', T['auth'], 'Pagină SignUp / Înregistrare', deps='TUR-04', state='selected')),
])

# ═══ ECRANUL „HARTĂ" ═════════════════════════════════════════════════════════
# DOM real al MapView.tsx (ramurile, 2026-11-25): o ramură în lucru cu
# rădăcina strânsă „✓ 3", un obstacol care blochează (poarta, cu ocolire),
# un tichet gata, doi blocați și muchia `blk`; apoi o ramură terminată, ca
# după „Arată și închise" (noduri `.done`), și „Fără legături". Coordonatele
# sunt puse de mână, nu prin layoutBranch — bancul arată markup-ul și clasele
# reale, nu reproduce algoritmul.
B_W, B_H, B_GAP, B_RW, B_RH = 240, 64, 72, 52, 28


def ortho(x0, y0, xb, y1, x1):
    """Port 1:1 al `orthoPath` din lib/branchMap.ts."""
    if abs(y1 - y0) < 1:
        return 'M%g %gH%g' % (x0, y0, x1)
    sg = 1 if y1 > y0 else -1
    r = max(0, min(8, abs(y1 - y0) / 2, xb - x0, x1 - xb))
    return ('M%g %gH%gQ%g %g %g %gV%gQ%g %g %g %gH%g'
            % (x0, y0, xb - r, xb, y0, xb, y0 + sg * r, y1 - sg * r, xb, y1, xb + r, y1, x1))


def bm_node(x, y, nid, title, cls='', obst=False):
    lead = ('<span class="bm-ic">%s</span>' % ic('octagon-alert', 14)) if obst else (
        '<span class="ck%s">%s</span>' % (' on' if 'done' in cls else '', ic('check', 12) if 'done' in cls else ''))
    return ('<button type="button" class="bm-node%s" style="left:%dpx;top:%dpx;width:%dpx;height:%dpx">%s'
            '<span class="bm-id">%s</span><span class="bm-t">%s</span></button>'
            % ((' ' + cls) if cls else '', x, y, B_W, B_H, lead, nid, title))


def bm_branch(head_id, head_t, count, width, height, edges, nodes):
    return ('<section class="bm-branch"><div class="bm-head"><span class="bm-hid">%s</span>'
            '<span class="bm-ht">%s</span><span class="bm-hn">· %s</span></div>'
            '<div class="bm-band"><div class="bm-canvas" style="width:%dpx;height:%dpx">'
            '<svg class="bm-edges" width="%d" height="%d">%s</svg>%s</div></div></section>'
            % (head_id, head_t, count, width, height, width, height,
               ''.join('<path class="bm-edge%s" d="%s" />' % ((' ' + c) if c else '', d) for d, c in edges),
               ''.join(nodes)))


_C1 = B_W + B_GAP  # coloana 0 are și obstacolul, deci e lată cât un nod
_C2 = _C1 + B_W + B_GAP
_ROOT_Y, _OB_Y = 18, 92
_T7_Y = 55
_T8_Y, _T9_Y = 0, 110
_HARTA_LIVE = bm_branch(
    'TUR-01', 'Contul de comerciant', '3 deschise din 7', _C2 + B_W, 174,
    [(ortho(B_RW, _ROOT_Y + B_RH / 2, _C1 - B_GAP / 2, _T7_Y + B_H / 2, _C1), ''),
     (ortho(B_W, _OB_Y + B_H / 2, _C1 - B_GAP / 2, _T7_Y + B_H / 2, _C1), 'blk'),
     (ortho(_C1 + B_W, _T7_Y + B_H / 2, _C2 - B_GAP / 2, _T8_Y + B_H / 2, _C2), ''),
     (ortho(_C1 + B_W, _T7_Y + B_H / 2, _C2 - B_GAP / 2, _T9_Y + B_H / 2, _C2), '')],
    ['<button type="button" class="bm-root" style="left:0;top:%dpx">%s<b>3</b></button>' % (_ROOT_Y, ic('check', 12)),
     bm_node(0, _OB_Y, 'obstacol · Echipa API', 'API key de la procesatorul de plăți', 'obst blocking bypass', obst=True),
     bm_node(_C1, _T7_Y, 'TUR-07', 'Config webhook plăți și semnătura cererilor'),
     bm_node(_C2, _T8_Y, 'TUR-08', 'Trimite draft ofertă către client', 'blocked'),
     bm_node(_C2, _T9_Y, 'TUR-09', 'Rambursările din panoul de administrare', 'blocked')])
_HARTA_DONE = bm_branch(
    'TUR-02', 'Domeniul și certificatul', 'toate 2 închise', _C1 + B_W, B_H,
    [(ortho(B_W, B_H / 2, _C1 - B_GAP / 2, B_H / 2, _C1), '')],
    [bm_node(0, 0, 'TUR-02', 'Domeniul și certificatul', 'done'),
     bm_node(_C1, 0, 'TUR-05', 'Redirecționările de pe domeniul vechi', 'done')])

HARTA = (
    '<div class="bm"><div class="bm-bar"><span class="bm-sum">1 ramură în lucru · 2 fără legături · 1 terminată</span>'
    '<button type="button" class="chip bm-toggle on" aria-pressed="true">%sArată și închise</button></div>'
    % ic('check', 14)
    + _HARTA_LIVE
    + '<h3 class="bm-sect">Ramuri terminate · 1</h3>' + _HARTA_DONE
    + '<section class="bm-loose"><h3 class="bm-sect">Fără legături · 2</h3><div class="bm-grp">'
      '<button type="button" class="bm-grp-h" aria-expanded="true"><span class="bm-dot"></span>Fără temă'
      '<span class="bm-n">2</span><span class="bm-chev open">%s</span></button>'
      '<button type="button" class="bm-row"><span class="ck"></span><span class="bm-t">Textele pentru pagina de prețuri</span><span class="bm-id">TUR-11</span></button>'
      '<button type="button" class="bm-row done"><span class="ck on">%s</span><span class="bm-t">Logo în format vectorial</span><span class="bm-id">TUR-04</span></button>'
      '</div></section></div>' % (ic('chevron-right', 14), ic('check', 12))
)

# ═══ ECRANUL „AZI" ═══════════════════════════════════════════════════════════
def group(n, label, date, rows, gc):
    return ('<div class="list-group" style="--gc: %s"><div class="list-group-head">'
            '<span class="list-group-num">%d</span><span class="list-group-label">%s</span>%s</div>%s</div>'
            % (gc, n, label, '<span class="list-group-date">%s</span>' % date if date else '', rows))


QA = ('<div class="qa"><div class="qa-row">'
      '<span class="qa-plus">%s</span>'
      '<input class="qa-input" placeholder="Ce ai de făcut?" value="Sună la bancă mâine la 10" />'
      '</div><div class="qa-meta">'
      '<span class="chip date"><span class="chip-ico">%s</span>mâine 10:00'
      '<button class="chip-x" aria-label="Respinge data recunoscută">%s</button></span>'
      '<span class="chip bell"><span class="chip-ico">%s</span> memento la oră</span>'
      '<span class="chip">%s zilnic</span>'
      '<label class="qa-proj"><span class="t-dot" style="background:#6e7bff"></span>'
      '<select><option>Aplicație Turism</option></select></label>'
      '<span class="qa-hint"><kbd>↵</kbd> adaugă</span>'
      '</div></div>' % (ic('plus', 16), ic('calendar-check', 13), ic('x', 12),
                        ic('bell', 13), ic('rotate-cw', 12)))

PUSH = ('<div class="push-cta"><span class="push-cta-ico">%s</span>'
        '<div class="push-cta-txt"><strong>Activează mementourile</strong>'
        '<span>Notificările merg doar din aplicația de pe ecranul de start.</span></div>'
        '<button class="push-cta-btn">Activează</button>'
        '<button class="push-cta-x" aria-label="Ascunde">%s</button></div>'
        % (ic('bell', 20), ic('x', 15)))

# Evenimentele din Google Calendar (`EventRow.tsx`): bara calendarului în locul
# bifei, interval mono, titlu stins; banda de toată ziua sub capul zilei.
def erow(time, title, color, ended=False, day=None):
    return ('<button class="list-row event-row%s" style="--ev:%s"><span class="ev-bar"></span>'
            '<span class="t-time ev-time">%s</span><span class="list-title">%s</span>%s</button>'
            % (' ended' if ended else '', color, time, title,
               '<span class="ev-day">%s</span>' % day if day else ''))


def eband(*items):
    return '<div class="ev-band">%s</div>' % ''.join(
        '<button class="ev-band-item" style="--ev:%s"><span class="ev-band-title">%s</span>%s</button>'
        % (c, t, '<span class="ev-day">%s</span>' % d if d else '') for (t, c, d) in items)


# Grupul „Fixate" (`SmartListView`, `pinned`): primul în „Azi", piuneza în
# accent, rândurile cu ziua în cuvinte când scadența nu e azi (`.t-day`) și
# fără semnul din coadă — capul grupului îl spune deja.
def prow(title, proj, dot, day=None):
    tail = ('<span class="t-time t-day">%s</span>' % day) if day else ''
    tail += ('<span class="t-proj"><span class="t-dot" style="background:%s"></span>'
             '<span class="t-proj-name">%s</span></span>' % (dot, proj))
    return ('<button class="list-row task-row"><span class="list-check" role="checkbox" aria-checked="false" '
            'style="--pc:%s"><span class="ck"></span></span><span class="list-title">%s</span>'
            '<span class="t-tail">%s</span></button>' % (dot, title, tail))


PINNED = ('<div class="list-group" style="--gc: var(--accent)"><div class="list-group-head">'
          '<span class="list-group-ico pin">%s</span><span class="list-group-label">Fixate</span>'
          '<span class="list-group-num">2</span></div>%s%s</div>'
          % (ic('pin', 15),
             prow('Credențiale ANAF (user, parolă, cod SMS)', 'Inbox', '#0E9F8E'),
             prow('Depune declarația unică', 'Acte', '#e8590c', 'Mâine<span class="t-day-h"> 10:00</span>')))

AZI = (QA + PUSH + PINNED
       + group(2, 'Restanțe', None,
               trow('8 sep', 'Webhook Supabase → Mailjet', 'TUR', '#6e7bff', late=True, allday=True, bell=True)
               + trow('7 sep', 'Deploy funcția reminder-action', 'HZ', '#3ecf8e', late=True, allday=True),
               'var(--blocked)')
       + group(3, 'Azi', 'miercuri, 9 septembrie',
               eband(('Concediu Ana', '#0b8043', 'ziua 2/5'))
               + trow('—', 'Atașează bilete / chitanțe', 'TUR', '#6e7bff', allday=True)
               + erow('08:30–09:00', 'Standup', '#4285f4', ended=True)
               + trow('09:30', 'Cont Supabase (DB + Auth)', 'TUR', '#6e7bff', urgent=True, bell=True)
               + erow('11:00–12:00', 'Planificare trimestru', '#4285f4')
               + trow('14:00', 'Split datorii (sora: 40 cor.)', 'TUR', '#6e7bff'),
               'var(--accent)')
       + '<button class="done-toggle">%s Terminate azi (1)</button>' % ic('chevron-right', 15)
       + group(1, 'Mâine', 'joi, 10 septembrie',
               trow('07:00', 'Pagină SignUp / Înregistrare', 'TUR', '#6e7bff', bell=True), 'var(--accent)'))

# ═══ ECRANUL „LISTĂ" — panoul lateral ════════════════════════════════════════
# Singurul ecran al bancului cu două coloane. Se vede doar peste 1200px: sub
# prag `SplitView` nu randează `.split` deloc, iar formularul se întoarce în
# foaia de jos — deci o fereastră îngustă aici nu e o regresie, e comportamentul.
def lrow(tid, title, layer_color, done=False, urgent=False, docked=False, due=None, cur=False):
    # Inelul „Senin" în culoarea proiectului (`--pc` pe panou), chihlimbar pe urgent;
    # ID-ul în coada rândului (pe telefon iese).
    # `cur`: cursorul modului Vim (în aplicație e o regulă pe id, `VimStatus`).
    cls = 'list-row' + (' done' if done else '') + (' docked' if docked else '') + (' vim-cur' if cur else '')
    tail = ''
    if due:
        tail += '<span class="due-chip"><span class="dc-date">%s</span></span>' % due
    tail += '<span class="list-id">%s</span>' % tid
    ck = ('<span class="ck on">%s</span>' % ic('check', 12) if done
          else '<span class="ck%s"></span>' % (' urg' if urgent else ''))
    return ('<button class="%s" style="--layer-color:%s">'
            '<span class="list-check">%s</span>'
            '<span class="list-title">%s</span>'
            '<span class="row-tail">%s</span></button>'
            % (cls, layer_color, ck, title, tail))


def lgroup(num, label, count, color, rows):
    return ('<div class="list-group" style="--layer-color:%s">'
            '<div class="list-group-head"><span class="list-group-num">%s</span>'
            '<span class="list-group-label">%s</span>'
            '<span class="list-group-count">%s</span></div>%s</div>'
            % (color, num, label, count, rows))


LISTA_STANGA = (
    # Moduri pornite: jetoane cu ✕ în bandă și punctul pe „⋯". `Alex` e ales
    # CU ZERO tichete în val: cazul din f43add2 — filtrul rămâne vizibil.
    wave_band(mode_chip('Fără bifate') + mode_chip('Alex'), more_dot=True)
    + lgroup(1, 'Începe aici', 2, 'var(--layer-0)',
             lrow('TUR-01', 'Cont Supabase (DB + Auth)', 'var(--layer-0)', urgent=True, docked=True, due='9 sep')
             + lrow('TUR-02', 'Schema tabelelor', 'var(--layer-0)', done=True))
    + lgroup(2, 'Layer 2', 3, 'var(--layer-1)',
             lrow('TUR-04', 'Pagină SignUp / Înregistrare', 'var(--layer-1)')
             + lrow('TUR-05', 'Webhook Supabase → Mailjet', 'var(--layer-1)', due='12 sep', cur=True)
             + lrow('TUR-06', 'Import bilete din CSV', 'var(--layer-1)'))
    + lgroup(3, 'Layer 3', 1, 'var(--layer-2)',
             lrow('TUR-09', 'Split datorii între participanți', 'var(--layer-2)'))
)

# ── Rândul de jetoane al formularului (IssueForm.tsx, design/form-compact) ──
# Un singur rând sub titlu, cu NUMAI ce e setat; `.fc-pop` e popoverul unui
# jeton (pe banc adus în flux, vezi `<style>`).
def fchip(cls, inner, label=''):
    return '<button type="button" class="fc-chip %s" aria-label="%s">%s</button>' % (cls, label, inner)


def fc_row(extra=''):
    return ('<div class="fc-row" role="toolbar" aria-label="Proprietățile tichetului">'
            + fchip('due', ic('calendar-check', 14) + 'Azi <span class="fc-t">17:00</span>')
            + fchip('', ic('bell', 14) + 'la oră')
            + fchip('', ic('rotate-cw', 14) + 'Săptămânal')
            + fchip('', ic('layers', 14) + 'Val I')
            + fchip('who', '<span class="fc-av">IS</span><span class="fc-chip-t">Ionuț</span>')
            + fchip('icon', ic('paperclip', 16), 'Atașează')
            + fchip('icon', ic('plus', 16), 'Adaugă')
            + extra + '</div>')


FC_DATE_POP = (
    '<div class="fc-pop" role="dialog" aria-label="Scadență">'
    '<h4 class="fc-h">Ziua</h4><div class="fc-presets">'
    '<button class="fc-pre on">Azi<small>mie 14</small></button>'
    '<button class="fc-pre">Mâine<small>joi 15</small></button>'
    '<button class="fc-pre">Luni<small>19 oct</small></button>'
    '<button class="fc-pre">+1 săpt.<small>21 oct</small></button></div>'
    '<div class="fc-fields">'
    '<span class="native-pick fc-pick fc-pick-date">' + ic('calendar-check', 16) + '<span class="fc-pick-t">Azi</span>'
    '<small class="fc-pick-sub">mie 14 oct</small><input class="native-pick-input" type="date"></span>'
    '<span class="fc-time set"><span class="native-pick fc-pick fc-pick-time">' + ic('clock', 16) + '<span class="fc-pick-t">17:00</span>'
    '<input class="native-pick-input" type="time"></span><button class="fc-pick-x">' + ic('x', 14) + '</button></span>'
    '<button class="fc-link">scoate</button></div>'
    '<h4 class="fc-h">Memento</h4><div class="fc-seg">'
    '<button class="on">' + ic('check', 12) + 'la oră</button><button>−30m</button>'
    '<button>−1 zi</button><button>fără</button></div>'
    '<p class="fc-recur">' + ic('rotate-cw', 13) + '<span>Se repetă: săptămânal</span>'
    '<span>·</span><button class="fc-link">scoate</button></p>'
    '<div class="fc-foot"><kbd>Esc</kbd> închide, înapoi pe jeton</div></div>'
)

FC_WAVE_MENU = (
    '<div class="fc-pop fc-menu" role="menu" aria-label="Val">'
    '<button class="fc-mi" role="menuitem"><span class="fc-mi-t">Scratchpad</span></button>'
    '<button class="fc-mi" role="menuitem"><span class="fc-mi-t">I</span><span class="fc-mi-hint">activ</span></button>'
    '<button class="fc-mi on" role="menuitem"><span class="fc-mi-t">II</span>' + ic('check', 14) + '</button>'
    '<p class="fc-warn">„Schema tabelelor" este o dependență a „Pagină SignUp" (val 1). Nu poți muta tichetul.</p></div>'
)

FC_ADD_MENU = (
    '<div class="fc-pop fc-menu" role="menu" aria-label="Adaugă">'
    '<button class="fc-mi" role="menuitem">' + ic('tag', 15) + '<span class="fc-mi-t">Temă</span></button>'
    '<button class="fc-mi" role="menuitem">' + ic('user', 15) + '<span class="fc-mi-t">Persoană</span></button>'
    '<button class="fc-mi" role="menuitem">' + ic('zap', 15) + '<span class="fc-mi-t">Urgent</span></button>'
    '<button class="fc-mi dim" role="menuitem">' + ic('plus', 14) + '<span class="fc-mi-t">Temă nouă</span></button></div>'
)

LISTA_PANOU = (
    '<div class="sh-header">'
    '<button class="sh-close">%s</button>'
    '<button class="sh-copy">%s</button>'
    '<button class="sh-delete">%s</button>'
    '<span class="sh-break"></span>'
    '<button class="sh-check" role="checkbox" aria-checked="false"><span class="ck"></span></button>'
    '<span class="sh-title-wrap"><textarea class="sh-title-input" rows="1" '
    'style="height:52px">Cont Supabase (DB + Auth) cu politici RLS pe membership</textarea></span>'
    % (ic('x', 16), ic('copy', 15), ic('trash-2', 14))
    + fc_row()
    + '<button class="sh-save dirty">%s</button></div>' % ic('arrow-up', 16)
    + '<div class="sheet-scroll if-body">'
    + thread_row('unread') +
      '<div class="form-cols">'
      '<div class="form-col form-col-desc">'
      + MD_DESC_FIT + '</div>'
      '<div class="form-col form-col-right">'
      '<div class="deps-zone"><div class="deps-bar">'
      '<button class="dep-tab-btn on">%s Necesită<span class="dep-tab-count">1</span></button>'
      '<button class="dep-tab-btn">%s Permite<span class="dep-tab-count">2</span></button>'
      '<div class="dep-search-wrap-rel"><div class="dep-search-field">'
      '<input class="dep-search-input-sm" placeholder="Caută sau creează tichet…" /></div></div>'
      '</div>'
      '<div class="dep-card"><button class="dep-card-body"><span class="dep-card-id">TUR-02</span>'
      '<span class="dep-card-title">Schema tabelelor</span></button>'
      '<button class="dep-card-x">%s</button></div>'
      '</div></div></div></div>'
      % (ic('arrow-left', 13), ic('arrow-right', 13), ic('x', 12))
)

# Cursorul Vim (TUR-05) în lista ACTIVĂ aici; în „Listă · gol" apare ca în panoul inactiv.
LISTA = ('<div class="split has-pane">'
         '<div class="split-list" style="--vim-cur-bg:var(--accent-soft);--vim-cur-bar:var(--accent)"><div class="panel" style="--pc:#0E9F8E">' + LISTA_STANGA + '</div></div>'
         '<aside class="split-pane">' + LISTA_PANOU + '</aside></div>')

# Fără tichet deschis panoul nu există: lista ține toată lățimea (2026-10-14).
LISTA_GOL = ('<div class="split">'
             '<div class="split-list"><div class="panel" style="--pc:#0E9F8E">' + LISTA_STANGA.replace(' docked', '') + '</div></div>'
             '<aside class="split-pane" hidden></aside></div>')

# ═══ ECRANUL „CONTROALE" ═════════════════════════════════════════════════════
# Fiecare clasă care și-a pierdut chenarul, în starea normală și în cea activă.
def g(label, html):
    return '<div class="bench-group"><div class="bench-label">%s</div><div class="bench-row">%s</div></div>' % (label, html)


# ── Bara de fișiere ──────────────────────────────────────────────────────────
# Miniatura e un SVG inline, nu un fișier: un asset ar fi intrat în repo doar ca
# să existe o poză de 28px. Atenție la `%`-urile din data URI — grupul de mai jos
# se construiește prin concatenare, NU prin formatare cu `%`.
THUMB = ("data:image/svg+xml,%3Csvg%20xmlns='http://www.w3.org/2000/svg'%20width='40'%20height='40'%3E"
         "%3Crect%20width='40'%20height='40'%20fill='%236E7BFF'/%3E"
         "%3Ccircle%20cx='12'%20cy='12'%20r='5.5'%20fill='%23F2D680'/%3E"
         "%3Cpath%20d='M0%2040%20L15%2019%20L27%2031%20L33%2025%20L40%2040Z'%20fill='%232E6B52'/%3E%3C/svg%3E")


def att_del(armed=False):
    return ('<button class="att-del armed" aria-label="Confirmă ștergerea">' + ic('trash-2', 13) + '</button>'
            if armed else
            '<button class="att-del" aria-label="Șterge">' + ic('x', 13) + '</button>')


def att_img(armed=False, del_btn=True):
    return ('<span class="att-chip img"><button class="att-open" title="poza-1.jpg · 184 KB">'
            '<img src="' + THUMB + '" alt="poza-1.jpg"></button>'
            + (att_del(armed) if del_btn else '') + '</span>')


def att_file(name='contract-v3.pdf', icon='file-text', del_btn=True):
    return ('<span class="att-chip file"><button class="att-open" title="' + name + ' · 1.2 MB">'
            '<span class="att-ic">' + ic(icon, 20) + '</span>'
            '<span class="att-name">' + name + '</span></button>'
            + (att_del() if del_btn else '') + '</span>')


# Imaginea care n-a putut fi încărcată (offline): locul rămâne ocupat de iconița
# de tip. Un gol s-ar citi ca fișier pierdut.
ATT_OFF = ('<span class="att-chip img"><button class="att-open" title="indisponibil offline">'
           '<span class="att-ic off">' + ic('image', 20) + '</span></button></span>')

ATT_BUSY = '<span class="att-chip busy">2</span>'


def att_acts(disabled=False):
    d = ' disabled' if disabled else ''
    return ('<div class="att-acts">'
            '<button class="att-act"' + d + ' aria-label="Fă o poză">' + ic('camera', 18) + '</button>'
            '<button class="att-act"' + d + ' aria-label="Din galerie">' + ic('image', 18) + '</button>'
            '<button class="att-act"' + d + ' aria-label="Alt fișier">' + ic('plus', 18) + '</button>'
            '</div>')


# ── Galeria de imagini (lightbox) ───────────────────────────────────────────
# `.lb-back` e `position: fixed`, deci pe banc ar acoperi tot ecranul. Aici e
# ancorat în rând (vezi `.bench-gallery .lb-back`), ca săgețile și bara de sus
# să poată fi inspectate lângă restul controalelor.
def lightbox(n=3, i=2, armed=False):
    del_cls = ' armed' if armed else ''
    return ('<div class="lb-back">'
            '<div class="lb-bar">'
            '<span class="lb-name">poza-1.jpg</span>'
            '<span class="lb-count">' + str(i) + ' / ' + str(n) + '</span>'
            '<div class="lb-actions">'
            '<button class="lb-del' + del_cls + '" aria-label="Șterge">' + ic('trash-2', 16) + '</button>'
            '<button>Descarcă</button>'
            '<button aria-label="Închide">' + ic('x', 16) + '</button>'
            '</div></div>'
            '<div class="lb-body">'
            '<img src="' + THUMB + '" alt="poza-1.jpg" style="width:120px;height:120px">'
            '<button class="lb-nav prev" aria-label="Imaginea anterioară">' + ic('arrow-left', 22) + '</button>'
            '<button class="lb-nav next" aria-label="Imaginea următoare">' + ic('arrow-right', 22) + '</button>'
            '</div></div>')


def att_bar(chips='', n=None, acts=True, disabled=False):
    return ('<div class="att-zone"><div class="att-bar">'
            '<span class="att-anchor" title="Fișiere atașate">' + ic('paperclip', 16)
            + ('<span class="att-n">' + str(n) + '</span>' if n else '')
            + '</span><div class="att-strip">' + chips + '</div>'
            + (att_acts(disabled) if acts else '')
            + '</div></div>')


# ── FIRUL DE COMENTARII (Thread.tsx) ────────────────────────────────────────
# `.thread-comment`/`.thread-comment.mine` — DOM real: avatar + card, cardul
# fără chenar (saltul e `--surface` → `--surface-2` pentru „al meu"). O pasă
# (`.thread-handoff`) e text simplu aliniat dreapta, deliberat FĂRĂ casetă —
# un eveniment, nu un mesaj.
def thread_comment(mine, initials, name, time, text=None, atts=''):
    cls = 'thread-comment' + (' mine' if mine else '')
    av_cls = 'thread-avatar' + ('' if initials else ' empty')
    body = ''
    if text:
        body += '<div class="thread-comment-text">%s</div>' % text
    if atts:
        body += '<div class="att-strip thread-comment-atts">%s</div>' % atts
    return ('<div class="%s"><span class="%s">%s</span>'
            '<div class="thread-comment-body"><div class="thread-comment-card">'
            '<div class="thread-comment-head"><span class="thread-comment-name">%s</span>'
            '<span class="thread-comment-time">%s</span></div>%s</div></div></div>'
            % (cls, av_cls, initials or '', name, time, body))


def thread_handoff(a, b, time):
    return ('<div class="thread-handoff">%s → %s'
            '<span class="thread-handoff-time">%s</span></div>' % (a, b, time))


THREAD_EVENTS = (
    '<div class="thread-events">'
    + thread_comment(False, 'AL', 'Alex', '10:20',
                      'Poți arunca o privire peste schema propusă? Am atașat draftul.')
    + thread_comment(True, 'IS', 'Ionuț', '10:32', 'Arată bine, dau drumul azi.',
                      atts=att_file(name='schema-db.pdf', del_btn=False))
    + thread_handoff('Ionuț', 'Alex', '10:33')
    + '</div>'
)

# Caseta de scris — un fișier în curs de trimis, câmpul de text, iar dedesubt
# `.thread-to-wrap` cu meniul DESCHIS (starea „set", cu destinatar ales) ca să
# se vadă `.dep-dd-item`-urile lângă rest. Butonul „Trimite" arată deja
# eticheta de pasă, fiindcă `to !== undefined`.
THREAD_COMPOSE = (
    '<div class="thread-compose open">'
    '<div class="thread-pending"><span class="thread-pending-chip">'
    + ic('paperclip', 13) + '<span class="thread-pending-name">contract-v3.pdf</span>'
    '<button type="button" aria-label="Scoate contract-v3.pdf">' + ic('x', 11) + '</button>'
    '</span></div>'
    '<div class="thread-field"><textarea class="thread-textarea" rows="1" placeholder="Scrie un comentariu…"></textarea></div>'
    '<div class="thread-actions">'
    + att_acts()
    + '<div class="thread-to-wrap">'
      '<button type="button" class="thread-to-btn set">' + ic('arrow-right', 13) + ' către Alex</button>'
      '<div class="dep-dropdown thread-to-menu">'
      '<button type="button" class="dep-dd-item"><span class="dep-dd-title">Nimănui'
      '<span class="thread-to-sub">rămâne la creator</span></span></button>'
      '<button type="button" class="dep-dd-item"><span class="dep-dd-title">Alex</span></button>'
      '<button type="button" class="dep-dd-item"><span class="dep-dd-title">Ionuț (eu)</span></button>'
      '</div></div>'
    + '<span class="thread-hint">Enter trimite</span>'
    + '<button type="button" class="thread-send-btn">Trimite și pasează</button>'
    + '</div></div>'
)
# Caseta în repaus (`composerOpen` = false): un rând, doar linia de păr.
THREAD_COMPOSE_REST = (
    '<div class="thread-compose"><div class="thread-field">'
    '<span class="thread-me" aria-hidden="true">IO</span>'
    '<textarea class="thread-textarea" rows="1" placeholder="Scrie un comentariu…"></textarea>'
    '<button type="button" class="thread-clip" aria-label="Atașează un fișier">' + ic('paperclip', 16) + '</button>'
    '</div></div>'
)

FIR = (
    '<span class="if-field-label" style="display:block;margin-bottom:8px">Fir</span>'
    + THREAD_EVENTS + THREAD_COMPOSE_REST
    + '<div style="height:14px"></div>' + THREAD_COMPOSE
)

# ═══ ECRANUL „ALE MELE" — cutia de pase (InboxView.tsx) ══════════════════════
# `.inbox-dot`/`.inbox-dot.read` — bulina de necitit; gruparea „Necitite" /
# „Mai devreme" e doi `.list-group` obișnuiți, ca-n orice altă listă.
def irow(unread, initials, title, tid, who, ago):
    dot = 'inbox-dot' + ('' if unread else ' read')
    return ('<button class="list-row inbox-row">'
            '<span class="%s" aria-hidden="true"></span>'
            '<span class="origin-avatar">%s</span>'
            '<div class="inbox-body"><div class="list-title">%s</div>'
            '<div class="inbox-meta"><span class="mono">%s</span><span>de la %s</span>'
            '<time class="mono">%s</time></div></div></button>'
            % (dot, initials, title, tid, who, ago))


PE_MINE = (
    '<div class="list-group"><div class="list-group-head">'
    '<span class="list-group-num">2</span><span class="list-group-label">Necitite</span></div>'
    + irow(True, 'AL', 'Config webhook plăți', 'TUR-07', 'Alex', 'acum 12 min')
    + irow(True, 'RA', 'Trimite draft ofertă', 'TUR-08', 'Raluca', 'acum 2 h')
    + '</div>'
    + '<div class="list-group"><div class="list-group-head">'
    '<span class="list-group-num">1</span><span class="list-group-label">Mai devreme</span></div>'
    + irow(False, 'IS', 'Pagină SignUp / Înregistrare', 'TUR-06', 'Ionuț', '9 sep')
    + '</div>'
)


# ═══ ECRANUL „UTILIZATORI" — conturile (UsersView.tsx + UserForm.tsx) ════════
# Lista n-are niciun chenar: rândurile stau pe `--surface` cu `--amb`, despărțite
# de separatoare. Foaia contului e randată aici într-un `.bench-sheet` (același
# `--surface` ca `.sheet`, fără poziționarea fixă care ar acoperi bancul).
def urow(initial, name, email, access, unnamed=False):
    tag = '<span class="user-unnamed">fără nume</span>' if unnamed else ''
    return ('<button class="user-row"><span class="user-avatar">%s</span>'
            '<span class="user-id"><span class="user-name">%s%s</span>'
            '<span class="user-email">%s</span></span>'
            '<span class="user-access">%s</span>%s</button>'
            % (initial, name, tag, email, access, ic('chevron-right', 16, 'user-chev')))


def arow(color, name, role, notes=False):
    opts = ''.join(
        '<button class="acc-opt %s %s">%s</button>' % ('on' if r == role else '', 'is-' + k, lbl)
        for k, r, lbl in (('none', None, 'Fără'), ('read', 'read', 'Read'), ('write', 'write', 'Write')))
    # „Notițe" (valul 0) numai cu un rol, ca în UserForm.tsx.
    chip = ('<button class="acc-notes%s">%s Notițe</button>' % (' on' if notes else '', ic('notepad-text', 14))) if role else ''
    return ('<div class="acc-row"><span class="acc-dot" style="background:%s"></span>'
            '<span class="acc-name">%s</span><div class="acc-ctl"><div class="acc-toggle">%s</div>%s</div></div>'
            % (color, name, opts, chip))


UTILIZATORI = (
    '<header class="users-head"><div><h1 class="users-title">Utilizatori</h1>'
    '<p class="users-sub">Conturile care se pot loga și proiectele la care ajung.</p></div>'
    '<button class="btn-primary sm">%s Adaugă</button></header>' % ic('plus', 14)
    + '<div class="user-list">'
    + urow('I', 'Ionuț', 'ionut@exemplu.ro', 'toate proiectele')
    + urow('M', 'Mihai', 'mihai@exemplu.ro', '3 proiecte')
    + urow('A', 'ana.pop', 'ana.pop@exemplu.ro', 'fără acces', unnamed=True)
    + '</div>'
)

CONT = (
    '<div class="bench-sheet">'
    '<div class="sheet-head"><div class="eyebrow">%s Cont</div><h2>Mihai</h2>'
    '<p>Numele apare peste tot unde contul e ales: „Assigned to”, carduri, fir.</p></div>'
    % ic('user', 13)
    + '<div class="sheet-scroll">'
    '<div class="fld"><label>Nume</label><input value="Mihai" /></div>'
    '<div class="fld"><label>Email</label>'
    '<div class="fld-static">mihai@exemplu.ro</div></div>'
    '<div class="sheet-section-t"><span>Acces la proiecte</span>'
    '<span class="grant-badge">2 alocate</span></div>'
    '<div class="acc-grid">'
    + arow('#0EA5E9', 'MateCuSens', 'write', notes=True)
    + arow('#3ecf8e', 'Horizontal', 'read')
    + arow('#ffb454', 'PFA', None)
    + '</div>'
    '<div class="save-bar"><button>Salvează</button></div>'
    '<div class="sheet-section-t" style="margin-top:24px">Parolă</div>'
    '<div class="pw-row"><input placeholder="parolă nouă (min. 6)" />'
    '<button class="btn-ghost">Schimbă</button></div>'
    '<p class="fld-hint ok">Parolă schimbată.</p>'
    '<div class="sheet-section-t" style="margin-top:24px;color:var(--blocked)">Zonă periculoasă</div>'
    '<p class="fld-hint">Ștergerea contului îi taie accesul definitiv.</p>'
    '<div class="save-bar" style="padding-top:0">'
    '<button style="background:transparent;border:1px solid var(--blocked);color:var(--blocked)">'
    'Șterge contul</button></div>'
    '<div style="text-align:center;margin-top:6px">'
    '<button class="link-btn">Anulează</button></div>'
    '</div></div>'
)


CONTROALE = ''.join([
    g('Butoane de header',
      '<button class="back" aria-label="Înapoi">%s</button>'
      '<button class="header-sidebar-btn">%s</button>'
      '<button class="header-sidebar-btn" aria-pressed="true">%s</button>'
      '<button class="header-search-btn">%s</button>'
      '<button class="header-settings-btn">%s</button>'
      '<button class="header-info-btn">%s</button>'
      '<button class="header-refresh-btn">%s</button>'
      '<button class="header-new-btn">+ Tichet</button>'
      '<button class="theme-toggle">%s</button>'
      % (ic('arrow-left', 20), ic('panel-left', 15), ic('panel-left', 15), ic('search', 15),
         ic('settings-2', 15), ic('circle-question-mark', 15), ic('refresh-cw', 15), ic('settings', 16))),

    # Rotița de setări (AppSettings.tsx, refăcută 2026-11-27): grup cu titlu,
    # rânduri plate, segmente pe --surface-2, comutatorul (`.int-switch`)
    # oprit și pornit, rândul cu săgeată. Aici se vede dacă pista oprită a
    # comutatorului rămâne vizibilă pe ambele teme.
    g('Setări (rotița)',
      '<div class="app-settings" style="width:100%%;max-width:520px">'
      '<section class="as-group"><div class="as-group-h"><h3>Aspect</h3><span class="as-scope">pe acest dispozitiv</span></div>'
      '<div class="as-row as-row-ctl"><span class="as-row-text"><span class="as-row-label">Fundal</span></span>'
      '<div class="seg-row as-seg"><button class="seg on">%s Luminos</button><button class="seg">%s Întunecat</button></div></div>'
      '<div class="as-row as-row-stack"><span class="as-row-text"><span class="as-row-label">Mărimea textului</span></span>'
      '<div class="as-scale">'
      '<button class="seg as-scale-step s0"><span class="as-scale-aa">Aa</span><span class="as-scale-label">Normal</span></button>'
      '<button class="seg as-scale-step s1 on"><span class="as-scale-aa">Aa</span><span class="as-scale-label">Mare</span></button>'
      '<button class="seg as-scale-step s2"><span class="as-scale-aa">Aa</span><span class="as-scale-label">Foarte mare</span></button>'
      '<button class="seg as-scale-step s3"><span class="as-scale-aa">Aa</span><span class="as-scale-label">Maxim</span></button></div>'
      '<div class="as-sample"><span class="ck"></span><span class="as-sample-t">Așa arată textul unei sarcini.</span><span class="as-sample-time">09:30</span></div></div></section>'
      '<section class="as-group"><div class="as-group-h"><h3>Tastatură</h3></div>'
      '<label class="as-row"><span class="as-row-text"><span class="as-row-label">Mod Vim</span><span class="as-row-hint">Oprit, rămân <kbd>,</kbd> și <kbd>.</kbd></span></span><input type="checkbox" class="int-switch" checked></label>'
      '<label class="as-row"><span class="as-row-text"><span class="as-row-label">Oprit</span></span><input type="checkbox" class="int-switch"></label></section>'
      '<section class="as-group"><button class="as-row as-nav"><span class="as-nav-ic">%s</span>'
      '<span class="as-row-text"><span class="as-row-label">Coș</span><span class="as-row-hint">Tichetele șterse; le poți readuce.</span></span>%s</button></section></div>'
      % (ic('sun', 15), ic('moon', 15), ic('trash-2', 17), ic('chevron-right', 16))),

    g('Jetoane și badge-uri',
      '<span class="mini">TUR</span><span class="mini">val I / III</span>'
      '<span class="cnt">3</span>'
      '<span class="hprog"><span class="dot"></span>38%</span>'
      '<span class="tk-children">+2 din alt val</span>'
      '<span class="badge-now">Acum</span>'
      '<span class="due-chip"><span class="dc-date">9 sep</span><span class="dc-time">09:30</span>'
      '<span class="t-mark">' + ic('bell', 12) + '</span></span>'
      # Amândouă semnele mici pe același jeton (Task 6) — combinația care n-a
      # existat înainte și unde s-ar vedea o problemă de spațiere/culoare
      # între ele, fiindcă acum împart o singură clasă (`.t-mark`), nu una
      # per desen.
      '<span class="due-chip"><span class="dc-date">10 sep</span><span class="dc-time">08:00</span>'
      '<span class="t-mark">' + ic('bell', 12) + '</span>'
      '<span class="t-mark">' + ic('rotate-cw', 12) + '</span></span>'
      '<span class="due-chip late"><span class="dc-date">8 sep</span></span>'
      '<span class="type-badge">task</span><span class="type-badge ext">extern</span>'
      '<span class="acc-count">4</span>'
      '<span class="list-group-num">3</span><span class="wave-roman">II</span>'),

    g('Cipuri',
      '<span class="chip">simplu</span><span class="chip on">activ</span>'
      '<span class="chip date"><span class="chip-ico">' + ic('calendar-check', 13) + '</span>mâine 10:00</span>'
      '<span class="chip bell"><span class="chip-ico">' + ic('bell', 13) + '</span> memento</span>'
      '<button class="chip-add">+ temă</button>'
      '<button class="dep-chip"><span class="dep-chip-title">TUR-02</span></button>'
      '<button class="dep-chip on"><span class="dep-chip-title">TUR-04</span></button>'
      '<span class="assignee-chip-inline"><span class="assignee-avatar-sm">IS</span>'
      '<span class="assignee-name-sm">Ionuț (me)</span></span>'),

    g('Pastile de formular',
      '<button class="if-meta-pill">Fără</button>'
      '<button class="if-meta-pill active"><span class="if-meta-dot" style="background:#6e7bff"></span>Auth</button>'
      '<button class="if-meta-pill urgent-pill active">Urgent</button>'
      '<button class="if-meta-wave">I</button><button class="if-meta-wave active">II</button>'
      '<button class="if-meta-add">+</button>'),

    # Rândul de jetoane al formularului (design/form-compact). Fiecare stare:
    # fantoma „Dată" (fără fundal, doar text stins + iconiță — aici se vede
    # dacă a rămas lizibilă), restanța pe roșu, urgentul pe chihlimbar, data din titlu cu
    # inel, jetonul deschis pe accent, agrafa și „+" ca iconițe.
    g('Jetoanele formularului',
      fchip('due ghost', ic('calendar-check', 14) + 'Dată')
      + fchip('due', ic('calendar-check', 14) + 'Azi <span class="fc-t">17:00</span>')
      + fchip('due late', ic('calendar-check', 14) + 'Sâm 11/10')
      + fchip('due pending', ic('calendar-check', 14) + 'Mâine')
      + fchip('due open', ic('calendar-check', 14) + 'Joi <span class="fc-t">09:30</span>')
      + fchip('', ic('bell', 14) + 'la oră')
      + fchip('', ic('rotate-cw', 14) + 'Lunea și joia')
      + fchip('', ic('layers', 14) + 'Val V')
      + fchip('', '<span class="fc-dot" style="background:#7C3AED"></span><span class="fc-chip-t">Raportare</span>')
      + fchip('who', '<span class="fc-av">IS</span><span class="fc-chip-t">Ionuț</span>')
      + fchip('urgent', ic('zap', 14) + 'Urgent')
      + fchip('ghost', ic('sparkles', 14) + 'Curăță titlul')
      + fchip('icon', ic('x', 14))
      + '<span class="fc-tail">' + fchip('icon', ic('paperclip', 16))
      + fchip('icon open', ic('plus', 16)) + '</span>'
      + '<span class="fc-hint warn">și ce ai de făcut?</span>'),

    g('Popoverele jetoanelor', FC_DATE_POP + FC_WAVE_MENU + FC_ADD_MENU),

    g('Butoane',
      '<button class="btn-primary">Salvează</button>'
      '<button class="btn-ghost">Renunță</button>'
      '<button class="btn-danger">Șterge</button>'
      '<button class="if-btn-primary">Adaugă tichet</button>'
      '<button class="if-btn-ghost">Anulează</button>'
      '<button class="sh-save dirty">Salvează</button>'
      '<button class="sh-save dirty nudge">Nesalvat!</button>'
      '<button class="sh-save" disabled>Salvat</button>'
      '<button class="sh-close">' + ic('x', 16) + '</button>'
      '<button class="sh-copy">' + ic('copy', 15) + '</button>'
      '<button class="sh-delete">' + ic('trash-2', 14) + '</button>'
      '<button class="sh-delete confirming">Sigur?</button>'
      '<button class="wb-pill">' + '<span class="lb">Val</span><span class="n">2</span></button>'
      '<button class="wb-pill on">' + '<span class="lb">Val activ</span><span class="n">5</span></button>'
      '<button class="wb-pill wb-add">' + ic('plus', 16) + '</button>'
      '<button class="wb-pill wb-over">' + '<span class="lb">Încă 3</span>' + ic('chevron-down', 14) + '</button>'
      '<button class="wb-pill wb-over on">' + '<span class="lb">Încă 3</span>' + ic('chevron-down', 14) + '</button>'
      '<button class="wb-mode"><span>Arbore</span><span class="x">' + ic('x', 12) + '</span></button>'
      '<button class="wb-more">' + ic('ellipsis', 18) + '</button>'
      '<button class="wb-more on">' + ic('ellipsis', 18) + '<span class="dot"></span></button>'
      '<span class="native-pick fc-pick fc-pick-date unset">' + ic('calendar-check', 16) + '<span class="fc-pick-t">Alege data</span></span>'
      '<span class="fc-time"><span class="native-pick fc-pick fc-pick-time">' + ic('clock', 16) + '<span class="fc-pick-t">Oră</span></span></span>'
      '<span class="fc-time set"><span class="native-pick fc-pick fc-pick-time">' + ic('clock', 16) + '<span class="fc-pick-t">10:30</span></span>'
      '<button class="fc-pick-x">' + ic('x', 14) + '</button></span>'
      '<button class="fc-link">scoate</button>'
      '<button class="sidebar-new-btn">+ Proiect nou</button>'
      '<button class="qa-add">+ sub-tichet</button>'),

    g('File',
      '<div class="tabs"><button class="tab on">Ordine</button><button class="tab">Listă</button>'
      '<button class="tab">Hartă</button><button class="tab">Teme</button></div>'
      '<button class="sh-dep-tab on">Depinde de</button><button class="sh-dep-tab">Blochează</button>'
      '<button class="dep-tab-btn on">Curente</button><button class="dep-tab-btn">Toate</button>'),

    g('Containere',
      '<div class="layer-intro"><b>Layerele</b> se calculează din dependențe. Valul îl alegi tu.</div>'
      '<div class="banner">' + ic('triangle-alert', 15) + ' Valul are 3 tichete. Mută-le pe alt val înainte să-l poți șterge.</div>'
      '<div class="bulk-bar"><span class="bulk-count"><strong>4</strong> selectate</span>'
      '<div class="bulk-actions"><span class="bulk-label">Mută pe</span>'
      '<select class="bulk-wave-select"><option>— val —</option></select>'
      '<div class="bulk-sep"></div>'
      '<button class="bulk-btn danger">' + ic('trash-2', 15) + ' Șterge</button></div></div>'
      '<div class="toast on">Tichet salvat</div>'
      # `.toast` are acum două stări (Task 7): informativ, ca mai sus, și
      # ACȚIONABIL — după o bifă pe o sarcină recurentă. `.toast-act` e cazul
      # nou: fără fundal propriu, doar text plin în `--accent` (regula 3, un
      # singur accent), și era cel mai expus la „control fără fundal ȘI fără
      # chenar" — butonul stă direct pe fundalul `--surface` al toastului.
      '<div class="toast on">Gata · revine 21/09'
      '<button type="button" class="toast-act">ANULEAZĂ</button></div>'
      '<div class="dep-card"><button class="dep-card-body"><span class="dep-card-id">TUR-02</span>'
      '<span class="dep-card-title">Cont Supabase (DB + Auth)</span></button>'
      '<button class="dep-card-x">' + ic('x', 12) + '</button></div>'
      # Fără `.dep-empty-row`: rândul gol punctat a ieșit (macheta `panel-thread`).
      '<button type="button" class="desc-more" aria-expanded="false">' + ic('chevron-down', 15)
      + '<span>Arată tot</span><span class="desc-more-n">· încă 21 de rânduri</span></button>'
      '<button type="button" class="desc-more open" aria-expanded="true">' + ic('chevron-down', 15)
      + '<span>Restrânge</span></button>'),

    g('Câmpuri',
      '<div class="fld"><textarea rows="2" placeholder="Descrierea tichetului…"></textarea></div>'
      '<input class="dep-search-input" placeholder="Caută un tichet…" />'
      '<div class="dep-search-field"><input class="dep-search-input-sm" placeholder="Caută…" /></div>'),

    # Fixarea (`pinnedAt`): butonul de pe rândul ID-ului din foaia de tichet
    # (`.es-pin`) și cel din antetul formularului (`.sh-pin`, ascuns sub 900px),
    # oprit și pornit; semnul din coada unui rând fixat (`.t-pin`).
    g('Fixare (sarcini fixate sus)',
      '<div class="es-meta" style="width:150px"><span>TUR-12</span><button class="es-pin">%s</button></div>'
      '<div class="es-meta" style="width:150px"><span>TUR-12</span><button class="es-pin on">%s</button></div>'
      '<div class="sh-header" style="width:auto;padding:0"><button class="sh-pin">%s</button>'
      '<button class="sh-pin on">%s</button></div>'
      '<span class="t-tail"><span class="t-pin">%s</span><span class="t-time">09:30</span></span>'
      % (ic('pin', 15), ic('pin', 15), ic('pin', 15), ic('pin', 15), ic('pin', 13))),

    # Piuneza de rând pe desktop (`RowPin`): în repaus transparentă (aici forțată
    # vizibilă, ca la hover), pornită = accent cu capul plin; meniul de click
    # dreapta al rândului (`.ctx-menu`, „Fixează sus" + F).
    g('Fixare din rând (desktop)',
      '<button class="list-row task-row" style="width:300px"><span class="list-check"><span class="ck"></span></span>'
      '<span class="list-title">Hover pe rând</span><span class="t-tail"><span role="button" class="t-pin row-pin" style="opacity:1">%s</span>'
      '<span class="t-time">09:30</span></span></button>'
      '<button class="list-row task-row" style="width:300px"><span class="list-check"><span class="ck"></span></span>'
      '<span class="list-title">Rând fixat</span><span class="t-tail"><span role="button" class="t-pin row-pin on">%s</span>'
      '<span class="t-time">09:30</span></span></button>'
      '<div class="ctx-menu" style="position:static"><button class="as-item">%s Fixează sus<kbd class="ctx-key">F</kbd></button>'
      '<button class="as-item">%s Marchează urgent</button></div>'
      % (ic('pin', 13), ic('pin', 13), ic('pin', 18), ic('zap', 18))),

    g('Rânduri de listă',
      lrow('TUR-04', 'Rând normal', 'var(--layer-1)')
      + lrow('TUR-01', 'Deschis în panoul lateral', 'var(--layer-0)', docked=True)
      + lrow('TUR-02', 'Terminat', 'var(--layer-0)', done=True)),

    g('Panoul gol',
      '<div class="split-pane" style="height:180px"><div class="split-empty">' + ic('pencil', 22)
      + '<p>Alege un tichet din listă ca să-l editezi aici.</p></div></div>'),

    g('Indicii de tastatură',
      '<span class="qs-esc-badge">esc</span>'
      '<span class="qa-hint"><kbd>↵</kbd> adaugă</span>'
      '<div class="qs-footer"><kbd>↑↓</kbd> navighează <kbd>↵</kbd> deschide</div>'),

    # Modul Vim (src/vim.tsx): pastila cu modul și tastele, bara de căutare și
    # meniul de acțiuni (`m`). În aplicație stau `position: fixed`; aici în rând.
    g('Mod Vim',
      '<div class="vim-pill" style="position:static"><span class="vim-pill-mode">VIZUAL 3</span><kbd class="vim-pill-keys">g…</kbd></div>'
      '<div class="vim-pill" style="position:static"><span class="vim-pill-hint">Panoul rămâne pe HZ-12 — nesalvat · Ctrl+S</span></div>'
      '<div class="vim-find" style="position:static;width:360px"><span class="vim-find-k">/</span>'
      '<input class="vim-find-input" value="ofert"><span class="vim-find-n">2 potriviri</span></div>'
      # Meniul de acțiuni (`m`): rândul curent, unul stins cu motivul, ștergerea.
      '<div class="am-menu" role="menu" style="position:static">'
      '<div class="am-head"><span class="am-title">Acțiuni</span></div><div class="am-subject">3 tichete</div>'
      '<button class="am-item cur"><span class="am-label">Dată și oră<span class="am-more"> ›</span></span><kbd class="am-key">t</kbd></button>'
      '<button class="am-item"><span class="am-label">Urgent</span><kbd class="am-key">!</kbd></button>'
      '<button class="am-item off"><span class="am-label">Mută în proiect<span class="am-more"> ›</span></span><span class="am-why">doar pe un tichet</span><kbd class="am-key">M</kbd></button>'
      '<button class="am-item danger"><span class="am-label">Șterge (u anulează)</span><kbd class="am-key">Del</kbd></button>'
      '<div class="am-time">Oră: scrie cifrele (<kbd>1530</kbd>) + <kbd>Enter</kbd><b class="am-time-v">15:30</b></div>'
      '<div class="am-foot">litera sau j / k + Enter · Esc închide</div></div>'),

    # CARRY-FORWARD (Task 9 → Task 12): `.seg`/`.seg.on`/`.srow`/`.skey`/`.sval`
    # nu erau pe „Controale" — regresia „control fără fundal ȘI fără chenar"
    # nu se putea vedea cu ochii pentru foaia obstacolului. Grupul de mai jos
    # arată `.obst-row` (normal și `.ok`), `.obst-chip.blk` și `.card.blocat`.
    g('Obstacole',
      '<button class="obst-row"><span class="obst-row-id">TUR-B1</span>'
      '<span class="obst-row-title">API key provider extern</span>'
      '<span class="obst-row-own">Echipa API</span></button>'
      '<button class="obst-row ok"><span class="obst-row-id">TUR-B3</span>'
      '<span class="obst-row-title">Acces VPN clienți</span>'
      '<span class="obst-row-own">depășit</span></button>'
      '<span class="obst-chip blk">' + ic('octagon-alert', 10) + 'TUR-B1 · Echipa API</span>'
      '<div class="card blocat" style="border-radius:var(--r-m);padding:10px 14px;min-width:210px">'
      '<strong style="font-family:var(--display);font-size:13px">TUR-09 · card generic .card.blocat</strong></div>'),

    # `.seg`/`.seg.on` — ambele stări, nu doar cea apăsată: neapăsat e cel mai
    # probabil control invizibil din tot task-ul (fundal --surface-2, fără
    # chenar). `.srow`/`.skey`/`.sval` — rândul „Blochează" din ObstacleForm,
    # cu varianta mică `.seg.sm`.
    g('Comutator segmentat',
      '<div class="seg-row">'
      '<button class="seg">necunoscut</button>'
      '<button class="seg on">în așteptare</button>'
      '<button class="seg">depășit</button>'
      '<button class="seg">ocolit</button>'
      '</div>'
      '<div class="srow"><span class="skey">Blochează</span><span class="sval">'
      '<button class="seg sm on">Da</button><button class="seg sm">Nu</button>'
      '</span></div>'),

    # Bara de fișiere de deasupra descrierii. Aproape fiecare clasă de aici e un
    # control fără chenar (`.att-bar`, `.att-act`, `.att-chip`), deci exact ce
    # păzește ecranul ăsta. `.att-del` are `opacity: 0` până la hover; bancul îl
    # forțează vizibil (vezi `.bench-gallery .att-del`), altfel n-ar fi nimic de
    # văzut.
    g('Fișiere — bara',
      att_bar(att_img() + att_file() + ATT_OFF + ATT_BUSY, n=4)
      + att_bar()),

    g('Fișiere — stări',
      att_bar(att_img(armed=True) + att_file(name='arhiva-2026.zip', icon='file-archive'), n=2)
      + att_bar(acts=True, disabled=True)
      + '<div class="att-msg">Salvează tichetul, apoi atașează fișiere.'
      '<button class="att-msg-x" aria-label="Închide mesajul">' + ic('x', 16) + '</button></div>'),

    # Galeria: săgeți fără chenar peste imagine și butonul de ștergere armat.
    # Amândouă trăiesc pe negru opac, singurul loc unde linia de 1px e chiar
    # delimitarea — de-aia merită văzute lângă restul.
    g('Fișiere — galeria', lightbox()),
    g('Fișiere — galeria, ștergere armată', lightbox(armed=True)),

    # Zona de drop e coloana întreagă, nu bara. `min-height`/`border-right` sunt
    # anulate inline fiindcă aici lipsește grila formularului care le dă sens —
    # ce se verifică e evidențierea, nu geometria coloanei.
    g('Fișiere — zona de drop',
      '<div class="form-col-desc att-dropping" style="width:100%;min-height:auto;border-right:0">'
      '<label class="if-field-label" style="display:block;margin-bottom:8px">Descriere</label>'
      + att_bar(att_img(), n=1)
      + md_field('desc-fixed', 'height:70px')
      + '</div>'),

    # `.who-chip`/`.who-chip.on` — filtrul de om din „Listă". Normal e doar
    # `--surface-3`, fără chenar; activ e text plin + linia de 2px, ca peste
    # tot unde regula nr. 3 se aplică unei stări active.
    g('Filtru de om',
      '<button type="button" class="who-chip">Toți <span class="n">6</span></button>'
      '<button type="button" class="who-chip on">Alex <span class="n">0</span></button>'
      '<button type="button" class="who-chip">Nepasate <span class="n">2</span></button>'),

    # `.thread-to-btn`/`.thread-to-btn.set` și `.thread-send-btn` — normal ȘI
    # disabled (fără text de scris, fără destinatar, fără atașament).
    g('Fir — butonul „către" și „Trimite"',
      '<button type="button" class="thread-to-btn">' + ic('arrow-right', 13) + ' către…</button>'
      '<button type="button" class="thread-to-btn set">' + ic('arrow-right', 13) + ' către Alex</button>'
      '<button type="button" class="thread-send-btn">Trimite</button>'
      '<button type="button" class="thread-send-btn" disabled>Trimite</button>'),

    # `.origin`/`.holder` — linia de proveniență (cine l-a creat, neschimbată)
    # și jetonul de deținător (pe cine stă acum, se schimbă la fiecare pasă).
    # Trei stări de `.holder`: pasat altcuiva, pasat mie („(eu)"), și
    # `.holder.free` — „nepasat", fără avatar, text italic, mai șters.
    g('Proveniență și deținător',
      '<div class="origin"><span class="origin-avatar">AL</span><span>creat de Alex</span>'
      '<span class="dot">·</span><time class="mono">9 sep</time></div>'
      '<div class="holder"><span class="arrow">→</span><span class="origin-avatar">RA</span>'
      '<span class="who">Raluca</span></div>'
      '<div class="holder"><span class="arrow">→</span><span class="origin-avatar">IS</span>'
      '<span class="who">Ionuț</span><span class="me">(eu)</span></div>'
      '<div class="holder free">nepasat — stă la Alex</div>'),
])

# ═══ FOAIA RAPIDĂ (telefon) ══════════════════════════════════════════════════
# Ce deschide FAB-ul sub 900px: lista „Azi" estompată în spate, foaia lipită de
# tastatură (aici de fundul ecranului — bancul n-are tastatură). Titlul cu o dată
# recunoscută, descrierea, banda de dată deschisă și rândul de controale cu
# urgent aprins, ca starea activă să se vadă lângă cea normală.
FOAIE = ('<div class="sheet-bg on"></div>'
         '<div class="kb-sheet quick-sheet" role="dialog"><form class="qs-form">'
         '<span class="qa-wrap"><span class="qa-mirror">Sună la bancă <mark>mâine la 10</mark></span>'
         '<input class="qa-input" value="Sună la bancă mâine la 10" /></span>'
         '<textarea class="qa-desc" rows="2" placeholder="Descriere">Întreabă de dobânda la depozit</textarea>'
         '<div class="qs-when" role="group" aria-label="Scadența">'
         '<h4 class="fc-h">Ziua</h4><div class="fc-presets">'
         '<button type="button" class="fc-pre">Azi<small>mie 9</small></button>'
         '<button type="button" class="fc-pre on">Mâine<small>joi 10</small></button>'
         '<button type="button" class="fc-pre">Luni<small>14 sep</small></button>'
         '<button type="button" class="fc-pre">+1 săpt.<small>16 sep</small></button></div>'
         '<div class="fc-fields">'
         '<span class="native-pick fc-pick fc-pick-date">%s<span class="fc-pick-t">Mâine</span>'
         '<small class="fc-pick-sub">joi 10 sep</small><input class="native-pick-input" type="date"></span>'
         '<span class="fc-time set"><span class="native-pick fc-pick fc-pick-time">%s<span class="fc-pick-t">10:00</span>'
         '<input class="native-pick-input" type="time"></span><button type="button" class="fc-pick-x">%s</button></span>'
         '<button type="button" class="fc-link">scoate</button></div></div>'
         '<div class="qs-bar">'
         '<button type="button" class="qs-due on">%s<span class="qs-due-t">Mâine 10:00</span></button>'
         '<label class="qs-sel qs-proj"><span class="t-dot" style="background:#6e7bff"></span>'
         '<span class="qs-sel-t">Aplicație Turism</span><select><option>Aplicație Turism</option></select></label>'
         '<span class="qs-tools">'
         '<button type="button" class="qs-ico qs-urgent on" aria-label="Urgent">%s</button>'
         '<span class="qs-attach-wrap"><button type="button" class="qs-ico qs-attach on" aria-label="Atașează">%s'
         '<span class="qs-attach-n">2</span></button></span>'
         '<button type="button" class="qs-ico qs-more" aria-label="Formularul complet">%s</button>'
         '<button type="submit" class="qs-send" aria-label="Adaugă">%s</button>'
         '</span></div></form></div>'
         % (ic('calendar-check', 16), ic('clock', 16), ic('x', 14), ic('calendar-check', 15), ic('zap', 16), ic('paperclip', 16),
            ic('ellipsis', 16), ic('arrow-up', 18)))

SCREENS = {
    'ordine': ('Aplicație Turism', 'Ordine · val I', 'TU', True, True,
               '<div class="tabs"><button class="tab on">Ordine</button><button class="tab">Listă</button>'
               '<button class="tab">Hartă</button><button class="tab">Teme</button></div>'
               '<div class="panel">' + ORDINE + '</div>'),
    'azi': ('Azi', 'miercuri, 9 septembrie', None, False, False, '<div class="panel smart-list">' + AZI + '</div>'),
    'lista': ('Aplicație Turism', 'Listă · val I · panou lateral', 'TU', True, True,
              '<div class="tabs"><button class="tab">Ordine</button><button class="tab on">Listă</button>'
              '<button class="tab">Hartă</button><button class="tab">Teme</button></div>' + LISTA),
    'lista-gol': ('Aplicație Turism', 'Listă · niciun tichet ales', 'TU', True, True,
                  '<div class="tabs"><button class="tab">Ordine</button><button class="tab on">Listă</button>'
                  '<button class="tab">Hartă</button><button class="tab">Teme</button></div>' + LISTA_GOL),
    # MapView.tsx randează `.bm` direct, fără `.panel` în jur — screen()
    # pune deja tot corpul într-un singur `.view` (ca ProjectDetail.tsx), deci
    # aici nu se mai adaugă alt înveliș.
    'harta': ('Aplicație Turism', 'Hartă · ramuri', 'TU', True, True,
              '<div class="tabs"><button class="tab">Ordine</button><button class="tab">Listă</button>'
              '<button class="tab on">Hartă</button><button class="tab">Teme</button></div>'
              + HARTA),
    'utilizatori': ('Utilizatori', 'conturi și acces', ic('users', 18), False, False,
                    '<div class="panel">' + UTILIZATORI + '</div>'),
    'cont': ('Utilizatori', 'foaia unui cont', ic('users', 18), False, False,
             '<div class="panel">' + CONT + '</div>'),
    'descriere': ('Aplicație Turism', 'Descriere · citită și scrisă', 'TU', True, True, DESCRIERE),
    'controale': ('Controale', 'fiecare clasă, normal și activ', None, False, False,
                  '<div class="panel bench-gallery">' + CONTROALE + '</div>'),
    # Firul (Thread.tsx) trăiește în formularul docat, la fel ca „Listă" —
    # de-aia și-l ia pe `LISTA_STANGA` (aceeași bară de val + filtru de om)
    # ca fundal pentru panoul din dreapta, doar că panoul arată firul, nu
    # meta+dependențe.
    'fir': ('Aplicație Turism', 'Fir · TUR-07', 'TU', True, True,
            '<div class="split has-pane">'
            '<div class="split-list"><div class="panel" style="--pc:#0E9F8E">' + LISTA_STANGA + '</div></div>'
            '<aside class="split-pane">'
            '<div class="sh-header">'
            '<button class="sh-close">%s</button>'
            '<button class="sh-copy">%s</button>'
            '<button class="sh-delete">%s</button>'
            '<span class="sh-title-wrap"><textarea class="sh-title-input" rows="1" '
            'style="height:26px">Config webhook plăți</textarea></span>'
            '<button class="sh-save" disabled>%s</button></div>'
            % (ic('x', 16), ic('copy', 15), ic('trash-2', 14), ic('arrow-up', 16))
            + '<div class="sheet-scroll if-body">' + FIR + '</div>'
            + '</aside></div>'),
    # Cutia de pase — al patrulea tab, fără crumb de proiect (InboxView.tsx
    # n-are `project`, vezi Header cu `inbox` prop în App.tsx).
    'foaie': ('Azi', 'foaia rapidă · telefon', None, False, False,
              '<div class="panel smart-list">' + AZI.replace(QA, '') + '</div>' + FOAIE),
    'pe-mine': ('Ale mele', 'Ce ți-a pasat cineva.', ic('user', 18), False, False,
                '<div class="panel inbox-pad">' + PE_MINE + '</div>'),
}


def screen(key):
    title, crumb, logo, back, prog, body = SCREENS[key]
    # Pe telefon colțul e mereu ☰ (sertarul) — și în proiect: părintele unui
    # proiect deschis din sertar e „Azi", nu o listă de proiecte. `back` a
    # rămas în tuplu doar ca istoric al ecranelor.
    head = '<button class="header-drawer-btn" aria-label="Meniu">%s</button>' % ic('menu', 20)
    head += '<div class="logo">%s</div>' % (logo if logo else ic('calendar-days', 18))
    head += '<div class="htxt"><h1>%s</h1><div class="crumb">%s</div></div>' % (title, crumb)
    if prog:
        head += '<div class="hprog"><span class="dot"></span>38%</div>'
    head += '<button class="header-info-btn" aria-label="Referință">%s</button>' % ic('circle-question-mark', 15)
    return ('<section class="bench-screen" data-screen="%s" hidden><header>%s</header>'
            '<main><div class="view">%s</div></main></section>' % (key, head, body))


# Trei destinații: „+" a ieșit din bară (e FAB-ul plutitor), iar „Proiecte"
# a intrat în sertar (☰). „Ale mele" are `.tb-badge` pentru necitite (vezi
# TabBar din App.tsx). Bara se vede doar sub 900px, la fel ca în aplicație.
TABBAR = ('<nav class="tabbar">'
          '<button class="on"><span class="tb-ico">%s</span>Azi</button>'
          '<button><span class="tb-ico">%s</span>7 zile</button>'
          '<button><span class="tb-ico">%s<span class="tb-badge">2</span></span>Ale mele</button></nav>'
          % (ic('calendar-days', 21), ic('calendar-range', 21), ic('user', 21)))


def drow(icon, label, count=None, on=False, extra=''):
    return ('<button class="dr-row%s"><span class="dr-row-ico">%s</span><span class="dr-row-label">%s</span>%s%s</button>'
            % (' on' if on else '', icon, label, extra, '<span class="dr-count">%d</span>' % count if count else ''))


def dpin(glyph, label, on=False):
    return ('<button class="dr-pin%s"><span class="dr-pin-ico">%s</span><span class="dr-pin-name">%s</span></button>'
            % (' on' if on else '', glyph, label))


# Sertarul (Drawer.tsx): cine ești + rotița, pătratele fixate (numai proiecte
# și filtre — navigarea nu se fixează), listele, apoi
# proiectele pe un salt de fundal. Fixed, ca în aplicație — peste ecranul „Azi".
SERTAR = ('<div class="drawer-bg"></div><nav class="drawer">'
          '<div class="dr-head"><span class="dr-avatar">IS</span><span class="dr-who"><span class="dr-name">Ionuț</span>'
          '<span class="dr-email">ionut@exemplu.ro</span><span class="me-build">Versiune · acum 2 min</span></span><button class="dr-gear">%s</button></div>'
          '<div class="dr-scroll"><div class="dr-pins">%s</div>'
          '<div class="dr-group">%s</div>'
          '<div class="dr-group dr-filters"><div class="dr-label">Filtre</div>%s'
          '<button class="dr-add">%s Filtru</button></div>'
          '<div class="dr-projects"><div class="dr-label">Proiecte</div>%s'
          '<button class="dr-add">%s Proiect</button></div></div></nav>'
          % (ic('settings', 19),
             dpin('<span class="pin-prefix" style="color:#0EA5E9">TU</span>', 'Aplicație Turism', on=True)
             + dpin(ic('inbox', 20), 'Inbox') + dpin(ic('list-filter', 20), 'Ale lui Mihai'),
             drow(ic('calendar-days', 19), 'Azi', 4, extra='<span class="sl-late">2</span>')
             + drow(ic('calendar-range', 19), '7 zile', 11)
             + drow(ic('user', 19), 'Ale mele', extra='<span class="sl-new">2</span>')
             + drow('<span class="proj-inbox" style="color:#6B7280">%s</span>' % ic('inbox', 19), 'Inbox', 7),
             drow(ic('list-filter', 19), 'Ale lui Mihai', 9) + drow(ic('zap', 19), 'Urgente, serviciu', 3),
             ic('plus', 16),
             drow('<span class="dr-dot" style="background:#0EA5E9"></span>', 'Aplicație Turism', 23, on=True)
             + drow('<span class="dr-dot" style="background:#D9A661"></span>', 'Casă', 5)
             + drow('<span class="dr-dot" style="background:#63B79F"></span>', 'Un proiect cu un nume foarte lung care nu încape', 128),
             ic('plus', 16)))
SCREENS['sertar'] = ('Azi', 'sertarul (☰) · telefon', None, False, False,
                     '<div class="panel smart-list">' + AZI.replace(QA, '') + '</div>' + SERTAR)

SHELL = """<!doctype html>
<html lang="ro" data-theme="dark">
<head>
<meta charset="utf-8" />
<meta name="viewport" content="width=device-width, initial-scale=1" />
<title>Horizontal — banc de probă</title>
<!-- CSS-ul REAL al aplicației. Generat de design/build-preview.py; nu edita
     acest fișier de mână, se rescrie. -->
<link rel="stylesheet" href="../src/styles.css" />
<script>
  // Ca `installNarrow` din src/lib/narrow.ts, înainte de conținut: CSS-ul de
  // telefon atârnă de `<html data-narrow>`, panoul lateral de `<html data-wide>`.
  (function () {
    var mq = matchMedia('(max-width: 899px)'), wq = matchMedia('(min-width: 1200px)');
    var sync = function () {
      document.documentElement.toggleAttribute('data-narrow', mq.matches);
      document.documentElement.toggleAttribute('data-wide', wq.matches);
    };
    sync(); mq.addEventListener('change', sync); wq.addEventListener('change', sync);
  })();
</script>
<style>
  /* Numai schela bancului. Nimic de aici nu ajunge în aplicație. */
  body { overflow: auto; background: #08080a; }
  [data-theme='light'] body { background: #dfe6ef; }
  .bench-bar {
    position: fixed; top: 0; left: 0; right: 0; z-index: 100;
    display: flex; gap: 6px; align-items: center; justify-content: center;
    padding: 8px; background: rgba(0,0,0,.6); backdrop-filter: blur(8px);
    font-family: var(--mono); font-size: 11px;
  }
  .bench-bar button {
    padding: 5px 11px; border-radius: 6px; background: rgba(255,255,255,.08);
    color: #cfd2dc; font-family: inherit; font-size: inherit; letter-spacing: .06em;
    text-transform: uppercase; border: 0; cursor: pointer;
  }
  .bench-bar button.on { background: var(--accent); color: var(--on-accent); }
  .bench-bar .sep { width: 1px; height: 18px; background: rgba(255,255,255,.15); margin: 0 6px; }
  #app { margin-top: 44px; height: calc(100dvh - 44px); }
  .bench-screen[hidden] { display: none; }
  /* Sertarul e fixed de la marginea de sus; pe banc ar sta sub bara bancului. */
  .drawer, .drawer-bg { top: 44px; }
  .bench-screen { display: contents; }
  /* Galeria: etichetă mono peste fiecare grup, controalele înșirate. */
  .bench-group { margin-bottom: 26px; }
  .bench-label {
    font-family: var(--mono); font-size: 9.5px; letter-spacing: .18em;
    text-transform: uppercase; color: var(--txt-faint); margin-bottom: 10px;
  }
  .bench-row { display: flex; flex-wrap: wrap; gap: 9px; align-items: center; }
  .bench-row > .tabs, .bench-row > .bulk-bar, .bench-row > .toast,
  .bench-row > .banner, .bench-row > .layer-intro, .bench-row > .dep-card,
  .bench-row > .fld, .bench-row > .qs-footer,
  .bench-row > .seg-row, .bench-row > .srow,
  .bench-row > .att-zone, .bench-row > .att-msg,
  .bench-row > .form-col-desc { width: 100%; }
  .bench-gallery .toast { position: static; transform: none; opacity: 1; }
  /* `.att-del` apare la hover; pe banc n-ar fi nimic de inspectat. */
  .bench-gallery .att-del { opacity: 1; }
  .bench-gallery .bulk-bar { position: static; transform: none; }
  /* `.fc-pop` (popoverul unui jeton din formular) e `absolute` sub rând în
     aplicație; pe banc e adus în flux, cu același `--surface` + `--amb-lg`. */
  .bench-gallery .fc-pop { position: static; }
  /* `.lb-back` e fixed în aplicație; pe banc ar acoperi ecranul. */
  /* `.sheet` e fixed în aplicație; pe banc ar acoperi ecranul. Fundalul e
     același `--surface`, deci ce se vede aici e ce se vede în foaie. */
  .bench-sheet { background: var(--surface); border-radius: var(--r); padding: 18px; max-width: 480px; box-shadow: var(--amb); }
  .bench-gallery .lb-back { position: relative; inset: auto; z-index: auto; width: 100%; height: 230px; border-radius: var(--r); }
</style>
</head>
<body>
<div class="bench-bar">
  <button data-go="ordine">Ordine</button>
  <button data-go="azi">Azi</button>
  <button data-go="lista">Listă</button>
  <button data-go="lista-gol">Listă · gol</button>
  <button data-go="harta">Hartă</button>
  <button data-go="fir">Fir</button>
  <button data-go="foaie">Foaie rapidă</button>
  <button data-go="pe-mine">Ale mele</button>
  <button data-go="sertar">Sertar</button>
  <button data-go="utilizatori">Utilizatori</button>
  <button data-go="cont">Cont</button>
  <button data-go="descriere">Descriere</button>
  <button data-go="controale">Controale</button>
  <span class="sep"></span>
  <button id="bench-theme">Temă</button>
</div>

<div id="app">
__SCREENS__
__TABBAR__
</div>

<script>
  var root = document.documentElement;
  function show(key) {
    document.querySelectorAll('.bench-screen').forEach(function (s) {
      s.hidden = s.dataset.screen !== key;
    });
    document.querySelectorAll('.bench-bar [data-go]').forEach(function (b) {
      b.classList.toggle('on', b.dataset.go === key);
    });
    location.hash = key;
  }
  document.querySelectorAll('.bench-bar [data-go]').forEach(function (b) {
    b.addEventListener('click', function () { show(b.dataset.go); });
  });
  document.getElementById('bench-theme').addEventListener('click', function () {
    root.setAttribute('data-theme', root.getAttribute('data-theme') === 'dark' ? 'light' : 'dark');
  });
  show(location.hash.slice(1) || 'ordine');
</script>
</body>
</html>
"""

html = (SHELL
        .replace('__SCREENS__', ''.join(screen(k) for k in ('ordine', 'azi', 'lista', 'lista-gol', 'harta', 'fir', 'foaie', 'pe-mine', 'sertar', 'utilizatori', 'cont', 'descriere', 'controale')))
        .replace('__TABBAR__', TABBAR))
out = os.path.join(ROOT, 'design/preview.html')
io.open(out, 'w', encoding='utf-8').write(html)
print('design/preview.html — %d KB' % (len(html.encode()) // 1024))
