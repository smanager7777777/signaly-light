# Распознавание русской речи: какая модель точнее на открытых записях (Свет-11). python3 tests/asr.py <папка моделей sherpa-onnx> → таблица
# Записи — Golos (Сбер): короткие фразы колонке вблизи и издалека; SOVA RuDevices — живая речь; берутся с huggingface на время проверки и не хранятся.
import glob, io, json, os, re, sys, time, urllib.request, random
import numpy as np, soundfile as sf, pyarrow.parquet as pq, sherpa_onnx, soxr
from num2words import num2words
M = sys.argv[1]; N = int(os.environ.get('N', 500))
def get(u, p):
    if not os.path.exists(p): urllib.request.urlretrieve(u, p)
    return p
def norm(t):
    t = t.lower().replace('ё', 'е').replace('%', ' процентов '); t = re.sub(r'\d+', lambda m: ' ' + num2words(int(m[0]), lang='ru').replace('ё', 'е') + ' ', t) if re.search(r'\d', t) else t
    return re.sub(r'[^а-яa-z ]+', ' ', t).split()
def dist(a, b):
    d = list(range(len(b) + 1))
    for i, x in enumerate(a, 1):
        p, d[0] = d[0], i
        for j, y in enumerate(b, 1): p, d[j] = d[j], min(d[j] + 1, d[j - 1] + 1, p + (x != y))
    return d[-1]
def load(repo, col):
    L = json.load(urllib.request.urlopen(f'https://huggingface.co/api/datasets/{repo}/parquet/default/test')); R = []; random.seed(5)
    for u in L[:2]:
        t = pq.read_table(get(u, '/tmp/' + re.sub(r'\W+', '_', u)[-60:] + '.parquet')); c = next(k for k in t.column_names if k in (col, 'transcription', 'transcript', 'text')); a = t.column('audio').to_pylist(); x = t.column(c).to_pylist()
        R += list(zip(a, x))
    random.shuffle(R); o = []
    for a, x in R:
        w = norm(x or '')
        if not 1 < len(w) < 25: continue
        s, sr = sf.read(io.BytesIO(a['bytes']), dtype='float32', always_2d=True); s = s.mean(1); s = s if sr == 16000 else soxr.resample(s, sr, 16000).astype('float32'); o.append((s, w))
        if len(o) >= N: break
    return o
def tr(d, **k): f = lambda n: next(iter(sorted(glob.glob(f'{M}/{d}/**/{n}*.int8.onnx', recursive=True)) or sorted(glob.glob(f'{M}/{d}/**/{n}*.onnx', recursive=True)))); return dict(encoder=f('encoder'), decoder=f('decoder'), joiner=f('joiner'), tokens=glob.glob(f'{M}/{d}/**/tokens.txt', recursive=True)[0], num_threads=4, **k)
def offline(d, **k): r = sherpa_onnx.OfflineRecognizer.from_transducer(**tr(d, **k)); return lambda s: (lambda q: (q.accept_waveform(16000, s), r.decode_stream(q), q.result.text)[2])(r.create_stream())
def online(d):
    r = sherpa_onnx.OnlineRecognizer.from_transducer(**tr(d))
    def f(s):
        q = r.create_stream(); q.accept_waveform(16000, s); q.accept_waveform(16000, np.zeros(16000 * 6 // 10, 'float32')); q.input_finished()
        while r.is_ready(q): r.decode_stream(q)
        return r.get_result(q)
    return f
W = {'GigaAM v4 int8': lambda: offline('gigaam4', model_type='nemo_transducer'), 'GigaAM v3 int8': lambda: offline('gigaam3', model_type='nemo_transducer'), 'Parakeet TDT 0.6B v3 int8': lambda: offline('parakeet', model_type='nemo_transducer'), 'Zipformer small ru int8': lambda: offline('zip'), 'Zipformer small ru (vosk) int8, потоковая': lambda: online('vosk')}
S = {'Golos вблизи': load('bond005/sberdevices_golos_10h_crowd', 'transcription'), 'Golos издалека': load('bond005/sberdevices_golos_100h_farfield', 'transcription'), 'SOVA живая речь': load('bond005/sova_rudevices', 'transcription')}
print({k: (len(v), round(sum(len(s) for s, _ in v) / 16000 / 60, 1)) for k, v in S.items()}, 'записей, минут')
for n, mk in W.items():
    try: t = time.time(); f = mk(); ld = time.time() - t
    except Exception as e: print(n, 'ОШИБКА', repr(e)[:300]); continue
    f(np.zeros(16000, 'float32')); o = []
    for k, l in S.items():
        t = time.time(); e = w = full = 0; bad = []
        for s, ref in l:
            h = norm(f(s)); d = dist(ref, h); e += d; w += len(ref); full += d == 0
            if d and len(bad) < 4: bad.append(' '.join(ref) + ' → ' + ' '.join(h))
        o.append(f"{k}: слов с ошибкой {100 * e / w:.1f} %, фраз целиком верно {100 * full / len(l):.0f} %, {1000 * (time.time() - t) / len(l):.0f} мс на фразу"); print('   ', n, '|', ' ;; '.join(bad))
    print('ИТОГ', n, '· загрузка', round(ld, 1), 'с ·', ' · '.join(o), flush=True)
