#!/usr/bin/env python3
"""Scrie design/cer-dens/index.html din sablon.html + iconițele lucide ale aplicației."""
import io, os, re, json
H = os.path.dirname(os.path.abspath(__file__))
D = os.path.join(H, '../../node_modules/lucide-react/dist/esm/icons')
N = 'menu search plus star calendar-days user bell zap paperclip ellipsis check chevron-right chevron-down x inbox settings arrow-up pin notebook-text sun moon layers columns-2 panel-left circle-alert maximize-2 link'.split()
def body(n):
    s = io.open(f'{D}/{n}.mjs', encoding='utf-8').read().split('node: [', 1)[1]
    out = ''
    for tag, a in re.findall(r'\[\s*"([a-z]+)"\s*,\s*\{(.*?)\}\s*\]', s, re.S):
        at = re.findall(r'"?([\w-]+)"?:\s*"([^"]*)"', a)
        out += '<%s %s/>' % (tag, ' '.join(f'{k}="{v}"' for k, v in at if k != 'key'))
    assert out, n
    return out
t = io.open(f'{H}/sablon.html', encoding='utf-8').read()
c = io.open(f'{H}/../cer/sablon.html', encoding='utf-8').read()  # cerul e scris o singură dată, în design/cer
cer = 'const RISE' + c.split('const RISE', 1)[1].split('let NOW=', 1)[0].replace('function sky(', 'function skyAt(')
t = t.replace('/*SKY*/', cer).replace('/*DATE*/{}', io.open(f'{H}/date.json', encoding='utf-8').read())
io.open(f'{H}/index.html', 'w', encoding='utf-8').write(t.replace('/*ICONS*/{}', json.dumps({n: body(n) for n in N})))
