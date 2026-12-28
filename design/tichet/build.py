#!/usr/bin/env python3
"""Scrie design/tichet/index.html din sablon.html + iconițele lucide ale aplicației."""
import io, os, re, json, base64
H = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(H, '../../node_modules/lucide-react/dist/esm/icons')
N = 'menu search plus star calendar-days user bell zap paperclip ellipsis check chevron-right chevron-down x inbox settings arrow-up pin notebook-text sun moon layers columns-2 tag download file-text corner-up-left clock trash repeat minimize-2 arrow-down panel-left circle-alert maximize-2 link'.split()
def body(n):
    s = io.open(f'{D}/{n}.mjs', encoding='utf-8').read().split('node: [', 1)[1]
    out = ''
    for tag, a in re.findall(r'\[\s*"([a-z]+)"\s*,\s*\{(.*?)\}\s*\]', s, re.S):
        at = re.findall(r'"?([\w-]+)"?:\s*"([^"]*)"', a)
        out += '<%s %s/>' % (tag, ' '.join(f'{k}="{v}"' for k, v in at if k != 'key'))
    assert out, n
    return out
t = io.open(f'{H}/sablon.html', encoding='utf-8').read()
# culorile, rândurile și bara laterală sunt cele din varianta elegantă, scrise o singură dată acolo
e = io.open(f'{H}/../elegant/sablon.html', encoding='utf-8').read()
t = t.replace('/*BAZA*/', e.split('<style>', 1)[1].split('</style>', 1)[0])
t = t.replace('/*DATE*/{}', io.open(f'{H}/../cer-dens/date.json', encoding='utf-8').read())
# pozele intră în pagină: un browser Flatpak vede doar fișierul deschis, nu și folderul
im = {f[:-4]: 'data:image/jpeg;base64,' + base64.b64encode(open(f'{H}/acum/{f}', 'rb').read()).decode() for f in ('desk-tichet.jpg', 'tel-complet.jpg')}
t = t.replace('/*POZE*/{}', json.dumps(im))
io.open(f'{H}/index.html', 'w', encoding='utf-8').write(t.replace('/*ICONS*/{}', json.dumps({n: body(n) for n in N})))
