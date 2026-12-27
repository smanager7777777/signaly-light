# Числа по журналам сборки real-*: python3 tests/real-score.py <truth.json> <папка с DUMP (json на запись)> [способ…]
# способ — ключ разбора в файле (dsp, old, sp, sc…) ; подробно по записям — SONGS=1
import json, glob, os, sys, warnings, numpy as np; warnings.filterwarnings('ignore')
import mir_eval
T = json.load(open(sys.argv[1])); D = [json.load(open(f)) for f in sorted(glob.glob(sys.argv[2] + '/*.json'))]; ways = sys.argv[3:] or ['dsp', 'old', 'sp', 'sc']
def f1(a, b, tol): # времена, мс
    a, b = np.array(a, float) / 1000, np.array(b, float) / 1000
    if not len(a): return None
    return mir_eval.onset.f_measure(a, b, window=tol / 1000)[0] if len(b) else 0.
def notes(a, b, tol, oct_=True): # [t, высота]; октава не важна
    if not a: return None
    if not b: return 0.
    b = sorted(b); used = set(); ok = 0; ts = [x[0] for x in b]; import bisect
    for t, p in a:
        i = bisect.bisect_left(ts, t - tol); best = None
        while i < len(b) and b[i][0] <= t + tol:
            if i not in used and min((b[i][1] - p) % 12, (p - b[i][1]) % 12) <= .6 and (best is None or abs(b[i][0] - t) < abs(b[best][0] - t)): best = i
            i += 1
        if best is not None: used.add(best); ok += 1
    p, r = ok / len(b), ok / len(a); return 2 * p * r / (p + r) if ok else 0.
KIND = lambda s: 'intro' if s == 'intro' else 'outro' if s == 'ending' else 'verse' if s.startswith('verse') or s == 'pre-chorus' else 'chorus' if s.startswith('chorus') else 'bridge' if s.startswith('bridge') or s == 'post-chorus' else None
MY = {'drop': 'chorus', 'build': 'verse', 'break': 'bridge', 'inst': 'bridge', 'solo': 'bridge'}
def rate(t, s, ln):
    o = {}; b = [x for x in s['beats']]; dn = [b[i] for i in s['bars'] if i < len(b)]; tb = np.array(t['beats']) / 1000; eb = np.array(b) / 1000; td = np.array(t['down']) / 1000; ed = np.array(dn) / 1000
    o['beat'] = mir_eval.beat.f_measure(tb, eb, .07) if len(eb) else 0.; o['down'] = mir_eval.beat.f_measure(td, ed, .07) if len(ed) else 0.
    c = mir_eval.beat.continuity(tb, eb) if len(eb) > 2 else (0, 0, 0, 0); o['CMLt'], o['AMLt'] = c[1], c[3]; o['dCMLt'] = mir_eval.beat.continuity(td, ed)[1] if len(ed) > 2 else 0.
    if t.get('parts') and s.get('parts'):
        P = [p for p in t['parts'] if p[1] > p[0]]; ref = sorted({x for p in P for x in p[:2]}); est = [p['t'] for p in s['parts']][1:]; ref = [x for x in ref if 3000 < x < ln - 3000]; est = [x for x in est if 3000 < x < ln - 3000]
        o['HR.5'] = f1(ref, est, 500); o['HR3'] = f1(ref, est, 3000); n = ok = cn = cr = ce = 0
        for q in range(0, int(ln), 200):
            z = next((KIND(p[2]) for p in P if p[0] <= q < p[1]), None); e = next((p['kind'] for p in s['parts'] if p['t'] <= q < p['end']), None); e = MY.get(e, e)
            if z: n += 1; ok += z == e; cr += z == 'chorus'; ce += e == 'chorus'; cn += z == e == 'chorus'
        if n: o['kind'] = ok / n; o['chorus'] = 2 * cn / (cr + ce) if cr + ce else None
    tr = s.get('tracks', {}); ev = lambda k: [e for e in tr.get(k, []) if e[4] >= 35]
    for k in ('kick', 'snare', 'hat'):
        if len(t['drums'][k]) > 20: o[k] = f1(t['drums'][k], [e[0] for e in ev(k)], 60)
    if len(t['bass']) > 20: o['bass'] = notes(t['bass'], [(e[0], e[3]) for e in ev('bass')], 90)
    if len(t['voc']) > 20: o['voc'] = notes(t['voc'], [(e[0], e[3]) for e in ev('vocal')], 120)
    return o
if __name__ == '__main__':
    cols = ['beat', 'CMLt', 'AMLt', 'down', 'dCMLt', 'HR.5', 'HR3', 'kind', 'chorus', 'kick', 'snare', 'hat', 'bass', 'voc']
    for name, sel in (('все', lambda i: True), ('песни (P)', lambda i: i[4] == 'P'), ('жанры (G)', lambda i: i[4] == 'G')):
        print('\n' + name + ' ' * 6 + ''.join(c.rjust(7) for c in cols))
        for w in ways:
            R = [rate(T[d['id']], d[w], d['len']) for d in D if d['id'] in T and sel(d['id']) and d.get(w)]
            print(w.ljust(12) + ''.join((str(round(100 * np.mean([r[c] for r in R if r.get(c) is not None]), 1)) if any(r.get(c) is not None for r in R) else '·').rjust(7) for c in cols) + '  записей ' + str(len(R)))
    if os.environ.get('SONGS'):
        for d in D:
            for w in ways:
                if d['id'] in T and d.get(w): r = rate(T[d['id']], d[w], d['len']); print(d['id'], w.ljust(8), ' '.join(c + ' ' + str(round(100 * r[c])) for c in cols if r.get(c) is not None), d['genre'])
