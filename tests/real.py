# Настоящая музыка для меры разбора: RWC Music Database (M. Goto, AIST; CC BY-NC 4.0, zenodo.org/records/17177919) — в программу не входит, нигде не хранится.
# python3 tests/real.py <доля> <всего долей> <папка>  → wav и songs.json; разметка — github.com/rwc-music (правят tests/real-score.js)
import csv, json, os, subprocess, sys
from remotezip import RemoteZip
k, n, d = int(sys.argv[1]), int(sys.argv[2]), sys.argv[3]; ann = os.environ['RWC_ANN']; fold = {}
for l in open(os.environ['BT_ANN'] + '/rwc/8-folds.split'):
    a, b = l.split(); fold[a] = int(b)
rows = {r['RWCID']: r for r in csv.DictReader(open(ann + '/metadata.csv', encoding='utf8'), delimiter=';')}
pick = ['RWC_P%03d' % i for i in range(2, 101, 5)] + ['RWC_P%03d' % i for i in range(4, 101, 5)] + ['RWC_G%03d' % i for i in list(range(1, 46)) + [52, 58, 61, 66, 70]]
have = [x for x in rows if any(x.startswith(p) for p in pick)]; mine = sorted(have)[k::n]; os.makedirs(d, exist_ok=True); out = []
with RemoteZip('https://zenodo.org/records/17177919/files/RWC-CGJPR.zip?download=1') as z:
    names = {os.path.basename(i)[:-4]: i for i in z.namelist() if i.endswith('.wav')}
    for x in mine:
        if x not in names: print('нет', x); continue
        z.extract(names[x], d); w = os.path.join(d, x + '.wav'); subprocess.run(['ffmpeg', '-loglevel', 'error', '-y', '-i', os.path.join(d, names[x]), '-ar', '44100', '-ac', '2', '-c:a', 'pcm_s16le', w], check=True); os.remove(os.path.join(d, names[x]))
        r = rows[x]; f = fold.get('rwc_popular_CD%s_%02d' % (r['CDNo'], int(r['TrackNo']))) if x[4] == 'P' else None
        out.append({'id': x, 'wav': w, 'fold': f, 'genre': r['GenreSub']}); print(x, r['GenreMain'], r['GenreSub'], 'часть', f, flush=True)
json.dump(out, open(d + '/songs.json', 'w'))
