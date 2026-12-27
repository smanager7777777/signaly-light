# Файлы моделей «*.svetmodel» для отдельного релиза models-N: python3 tools/packs.py <куда> <id> <название> <версия> <имя файла> <файл модели>…
# Больше LIMIT — несколько частей (предел файла в релизе GitHub — 2 ГБ). Формат — windows/modelpack.js.
import hashlib, json, os, sys
LIMIT = int(os.environ.get('LIMIT', 1_900_000_000)); out, id_, name, v, base, *files = sys.argv[1:]; os.makedirs(out, exist_ok=True)
def sha(p):
    h = hashlib.sha256()
    with open(p, 'rb') as f:
        while (b := f.read(1 << 22)): h.update(b)
    return h.hexdigest()
F = [dict(p=p, n=os.path.basename(p), size=os.path.getsize(p), sha=sha(p)) for p in files]; total = sum(f['size'] for f in F); parts = max(1, -(-total // LIMIT)); at = {f['n']: 0 for f in F}
for k in range(1, parts + 1):
    room = LIMIT; cut = []
    for f in F: n = min(room, f['size'] - at[f['n']]); cut.append(dict(n=f['n'], size=f['size'], sha=f['sha'], at=at[f['n']], len=n)); room -= n
    h = hashlib.sha256(); to = os.path.join(out, base + (f'-{k}' if parts > 1 else '') + '.svetmodel'); body = to + '.body'
    with open(body, 'wb') as w:
        for f, c in zip(F, cut):
            with open(f['p'], 'rb') as r:
                r.seek(c['at']); left = c['len']
                while left: b = r.read(min(left, 1 << 22)); h.update(b); w.write(b); left -= len(b)
            at[f['n']] += c['len']
    head = json.dumps(dict(id=id_, name=name, v=int(v), part=k, parts=parts, files=cut, bytes=sum(c['len'] for c in cut), sha=h.hexdigest()), ensure_ascii=False).encode()
    with open(to, 'wb') as w, open(body, 'rb') as r:
        w.write(b'SVETMODEL1 %d\n' % len(head) + head)
        while (b := r.read(1 << 22)): w.write(b)
    os.remove(body); print(os.path.basename(to), os.path.getsize(to) >> 20, 'МБ', flush=True)
assert all(at[f['n']] == f['size'] for f in F)
