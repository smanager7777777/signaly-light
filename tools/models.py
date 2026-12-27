# Модели нейросетевого разбора: скачать у авторов, проверить отпечаток, перевести в ONNX → windows/models/.
# Делает GitHub Actions (задание models); программа для Windows получает их внутри установщика, сеть ей не нужна.
# python3 tools/models.py [куда]      Нужны: numpy onnx onnxruntime tensorflow-cpu, а для долей и частей — torch, beat-this, omegaconf, hydra-core
# SVET_ONLY=spleeter,basicpitch — только эти
import hashlib, io, os, sys, tarfile, urllib.request, zipfile
import numpy as np, onnx
from onnx import helper as h, numpy_helper as nh, TensorProto as T
root = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
out = sys.argv[1] if len(sys.argv) > 1 else os.path.join(root, 'windows', 'models')
tmp = os.environ.get('SVET_TMP', '/tmp/svet-models'); os.makedirs(out, exist_ok=True); os.makedirs(tmp, exist_ok=True)

def get(url, name, sha):
    p = os.path.join(tmp, name)
    if not os.path.exists(p):
        print('скачиваю', url, flush=True)
        with urllib.request.urlopen(urllib.request.Request(url, headers={'User-Agent': 'signaly-light'}), timeout=300) as r, open(p + '.part', 'wb') as f:
            while (b := r.read(1 << 20)): f.write(b)
        os.replace(p + '.part', p)
    d = hashlib.sha256(open(p, 'rb').read()).hexdigest()
    if sha and d != sha: os.remove(p); raise SystemExit(name + ': отпечаток не сошёлся: ' + d)
    print(name, os.path.getsize(p) // 1024, 'КБ', d, flush=True); return p

# ---------- Spleeter 4 stems (Deezer, MIT: код и модели — github.com/deezer/spleeter, paper.md) ----------
# Четыре одинаковые U-Net; граф собирается по весам, свёртки — по байту на число (свой масштаб у каждого канала), счёт обычный.
def spleeter():
    import tensorflow as tf
    p = get('https://github.com/deezer/spleeter/releases/download/v1.4.0/4stems.tar.gz', '4stems.tar.gz', '3adb4a50ad4eb18c7c4d65fcf4cf2367a07d48408a5eb7d03cd20067429dfaa8')
    d = os.path.join(tmp, 'sp4'); os.makedirs(d, exist_ok=True)
    with tarfile.open(p) as t: t.extractall(d, filter='data')
    r = tf.train.load_checkpoint(os.path.join(d, 'model')); sfx = lambda i: '' if i == 0 else '_%d' % i; nodes, init, big = [], [], {}
    def const(n, a): init.append(nh.from_array(np.asarray(a, np.float32), n)); return n
    def add(op, ins, o, **k): nodes.append(h.make_node(op, ins, [o], name=o, **k)); return o
    def weight(n, a, ax): # веса свёртки → int8 + масштаб
        a = np.asarray(a, np.float32); sc = np.maximum(np.abs(a).max(axis=tuple(i for i in range(4) if i != ax)), 1e-9) / 127; sh = [1] * 4; sh[ax] = -1
        init.extend([nh.from_array(np.clip(np.round(a / sc.reshape(sh)), -127, 127).astype(np.int8), n + '_q'), nh.from_array(sc.astype(np.float32), n + '_s'), nh.from_array(np.zeros(sc.shape, np.int8), n + '_z')])
        return add('DequantizeLinear', [n + '_q', n + '_s', n + '_z'], n, axis=ax)
    kern = lambda n: r.get_tensor(n + '/kernel').transpose(3, 2, 0, 1)
    c = [0, 0, 0]
    def conv(x, t, **k): n = 'conv2d' + sfx(c[0]); c[0] += 1; return add('Conv', [x, weight(t + 'w', kern(n), 0), const(t + 'b', r.get_tensor(n + '/bias'))], t, **k)
    def up(x, t): n = 'conv2d_transpose' + sfx(c[1]); c[1] += 1; return add('ConvTranspose', [x, weight(t + 'w', kern(n), 1), const(t + 'b', r.get_tensor(n + '/bias'))], t, kernel_shape=[5, 5], strides=[2, 2], pads=[1, 1, 2, 2])
    def bn(x, t):
        g = lambda k, p='batch_normalization%s/' % sfx(c[2]): r.get_tensor(p + k); s = g('gamma') / np.sqrt(g('moving_variance') + 1e-3); q = g('beta') - g('moving_mean') * s; c[2] += 1
        return add('Add', [add('Mul', [x, const(t + 's', s.reshape(1, -1, 1, 1))], t + 'm'), const(t + 't', q.reshape(1, -1, 1, 1))], t)
    names = ['vocals', 'drums', 'bass', 'other']
    for s in names:
        x, sk = 'mix', []
        for k in range(6): v = conv(x, f'{s}_c{k}', kernel_shape=[5, 5], strides=[2, 2], pads=[1, 1, 2, 2]); sk.append(v); y = bn(v, f'{s}_cb{k}'); x = add('Elu', [y], f'{s}_ca{k}') if k < 5 else v
        for k in range(6): y = bn(add('Elu', [up(x, f'{s}_d{k}')], f'{s}_da{k}'), f'{s}_db{k}'); x = add('Concat', [sk[4 - k], y], f'{s}_dc{k}', axis=1) if k < 5 else y
        add('Sigmoid', [conv(x, f'{s}_m', kernel_shape=[4, 4], dilations=[2, 2], pads=[3, 3, 3, 3])], s)
    used = {i for n in nodes for i in n.input}; nodes = [n for n in nodes if n.output[0] in used or n.output[0] in names]; used = {i for n in nodes for i in n.input}
    nodes = [n for n in nodes if n.output[0] in used or n.output[0] in names]; used = {i for n in nodes for i in n.input}
    vi = lambda n: h.make_tensor_value_info(n, T.FLOAT, [1, 2, 512, 1024])
    m = h.make_model(h.make_graph(nodes, 'spleeter4', [vi('mix')], [vi(s) for s in names], [t for t in init if t.name in used]), opset_imports=[h.make_opsetid('', 17)], producer_name='signaly-light'); m.ir_version = 9
    onnx.checker.check_model(m); onnx.shape_inference.infer_shapes(m, strict_mode=True); onnx.save(m, os.path.join(out, 'spleeter4.onnx'))

# ---------- Basic Pitch (Spotify, Apache-2.0): модель лежит в пакете PyPI ----------
def basicpitch():
    p = get('https://files.pythonhosted.org/packages/py2.py3/b/basic-pitch/basic_pitch-0.4.0-py2.py3-none-any.whl', 'basic_pitch-0.4.0-py2.py3-none-any.whl', '738adb503aae7fdfc7d1e1511aa0ce35052315f260a19531ef4c356708425db0')
    with zipfile.ZipFile(p) as z: open(os.path.join(out, 'basicpitch.onnx'), 'wb').write(z.read('basic_pitch/saved_models/icassp_2022/nmp.onnx'))

# веса умножений, свёрток и LSTM → байт на число, свой масштаб у каждого выхода; при загрузке разворачиваются обратно, счёт обычный
def quant8(path, skip=()):
    m = onnx.load(path); g = m.graph; big = {t.name: t for t in g.initializer if t.data_type == T.FLOAT and np.prod(t.dims) >= 4096 and t.name not in skip}; ax = {}
    for n in g.node:
        for i, x in enumerate(n.input):
            if x in big: a = {'MatMul': 1 if i == 1 else None, 'Conv': 0 if i == 1 else None, 'ConvTranspose': 1 if i == 1 else None, 'LSTM': 1 if i in (1, 2) else None, 'Gemm': (0 if any(q.name == 'transB' and q.i for q in n.attribute) else 1) if i == 1 else None}.get(n.op_type); ax.setdefault(x, set()).add(a)
    new = []
    for x, a in ax.items():
        if len(a) != 1 or None in a: continue
        a = a.pop(); w = nh.to_array(big[x])
        if w.ndim < 2: continue
        sc = np.maximum(np.abs(w).max(axis=tuple(i for i in range(w.ndim) if i != a)), 1e-9) / 127; sh = [1] * w.ndim; sh[a] = -1
        g.initializer.remove(big[x]); g.initializer.extend([nh.from_array(np.clip(np.round(w / sc.reshape(sh)), -127, 127).astype(np.int8), x + '_q'), nh.from_array(sc.astype(np.float32), x + '_s'), nh.from_array(np.zeros(sc.shape, np.int8), x + '_z')])
        new.append(h.make_node('DequantizeLinear', [x + '_q', x + '_s', x + '_z'], [x], name=x + '_dq', axis=a))
    old = list(g.node); del g.node[:]; g.node.extend(new + old); onnx.checker.check_model(m); onnx.save(m, path)

def runs(f, x): import onnxruntime as o; return o.InferenceSession(f, providers=['CPUExecutionProvider']).run(None, x)

# ---------- Beat This! final0–2 (CPJKU, MIT: код и веса — README авторов): три больших сети, ответы усредняются ----------
JKU = 'https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/'
def beat_model(name, to, sha):
    import torch
    from beat_this.inference import load_model
    m = load_model(get(JKU + name + '.ckpt', name + '.ckpt', sha), 'cpu').eval()
    class W(torch.nn.Module):
        def __init__(s): super().__init__(); s.m = m
        def forward(s, x): r = s.m(x); return r['beat'], r['downbeat']
    w = W().eval(); r = np.random.RandomState(1); x = torch.from_numpy(np.clip(r.gamma(1.5, 1.2, (1, 1500, 128)), 0, 9).astype(np.float32)); f = os.path.join(out, to)
    with torch.inference_mode(): a = w(x)
    torch.onnx.export(w, (x,), f, input_names=['spect'], output_names=['beat', 'downbeat'], opset_version=17, dynamo=False)
    d = max(float(np.abs(p.numpy() - q).max()) for p, q in zip(a, runs(f, {'spect': x.numpy()}))); quant8(f); d2 = max(float(np.abs(p.numpy() - q).mean()) for p, q in zip(a, runs(f, {'spect': x.numpy()})))
    print(to, ': разница с PyTorch', d, ', после сжатия в среднем', d2, flush=True)
    if d > 0.05 or d2 > 0.25: raise SystemExit(to + ': перевод в ONNX неточен')
BEATS_SHA = ['8c328b45f59d8dd3dff219253ff6a8d6482be57d0133a29140e2febbf8eb8331', '365b553f43750717c907f32fbc42910f3b264d616654583df6e44472c93ead80', '8f810c0a44d3a979b0372b00fa61b4e3f83a8f2a6d963c7791b9d4852cdd1abc']
SMALL0_SHA = '6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b' # малая сеть v0.5.18 — только для меры (real.yml)
def beats():
    for i in range(3): beat_model('final%d' % i, 'beats%d.onnx' % i, BEATS_SHA[i])

# ---------- All-In-One (Taejun Kim, MIT: код и веса): части песни; восемь сетей по 0,3 млн чисел, ответы усредняются ----------
# Вход — четыре дорожки (бас, барабаны, остальное, голос): спектр madmom, 81 полоса, 100 кадров/с. Внимание NATTEN 0.14 переписано обычными действиями.
def parts():
    import torch, types
    p = get('https://files.pythonhosted.org/packages/b7/6d/e301dee03fb8b0d72e55ba6022d53cb0fd997437dd4693de34b1c605b90d/allin1-1.1.0-py3-none-any.whl', 'allin1-1.1.0-py3-none-any.whl', '90edc464637ce7f71113f518c320359e9fef3c17e71e4940cb3637c4081f800e'); d = os.path.join(tmp, 'allin1src')
    with zipfile.ZipFile(p) as z: z.extractall(d)
    import math
    def _n(x, i): return torch._shape_as_tensor(x)[i]
    memo = {} # окна общие для всех слоёв с тем же шагом: меньше узлов — сеть грузится в разы быстрее
    def win(t, k, dl): # индексы соседей и смещений [T, k]; у краёв окно сдвигается внутрь (natten_cpu_commons.h)
        if dl in memo: return memo[dl]
        fl = lambda x: torch.div(x, dl, rounding_mode='trunc'); r = k // 2; i = torch.arange(t); m = i - fl(i) * dl; a = fl(t) * dl; b = t - a; lo = (i - r * dl) < 0; hi = (i + r * dl) >= t # числа не отрицательные
        st = torch.where(lo, m, torch.where(hi, torch.where(m < b, a + m - 2 * r * dl, a + m - k * dl), i - r * dl)); pb = torch.where(lo, k - 1 - fl(i), torch.where(hi, fl(torch.clamp(t - i - 1, min=0)), torch.full_like(i, r))); q = torch.arange(k)
        memo[dl] = (st[:, None] + q * dl, pb[:, None] + q); return memo[dl]
    def att1(q, k, v, rpb, ks, dl): # по времени: q, k, v — [N, H, T, D]
        D = q.shape[3]; w, p = win(_n(q, 2), ks, dl); kv = torch.cat([k, v], -1)[:, :, w]; a = torch.softmax(torch.matmul(kv[..., :D], q.unsqueeze(-1)).squeeze(-1) + rpb[:, p], -1); return torch.matmul(a.unsqueeze(-2), kv[..., D:]).squeeze(-2)
    def att2(q, k, v, rpb, ks, dl): # по дорожкам и времени: [N, H, K, T, D], дорожек (с добивкой) ровно ks — окно по ним всегда целиком
        N, H, K, D = q.shape[0], q.shape[1], q.shape[2], q.shape[4]; w, p = win(_n(q, 3), ks, dl); ph = torch.tensor([[ks - 1 - i + j for j in range(ks)] for i in range(ks)]); assert K == ks and dl == 1
        g = lambda x: x.permute(0, 1, 3, 2, 4).flatten(3)[:, :, w].reshape(N, H, -1, ks, K, D).transpose(3, 4).reshape(N, H, -1, K * ks, D)
        s = torch.matmul(q.permute(0, 1, 3, 2, 4), g(k).transpose(-1, -2)) + rpb[:, ph][:, :, :, p].permute(0, 3, 1, 2, 4).flatten(3, 4); return torch.matmul(torch.softmax(s, -1), g(v)).permute(0, 1, 3, 2, 4)
    def fwd(s, h, output_attentions=False):
        q, k, v = (s.transpose_for_scores(f(h)) for f in (s.query, s.key, s.value)); two = q.dim() > 4; c = (att2 if two else att1)(q / math.sqrt(s.attention_head_size), k, v, s.rpb, s.kernel_size, s.dilation)
        c = c.permute(*((0, 2, 3, 1, 4) if two else (0, 2, 1, 3))).contiguous(); return (c.view(c.size()[:-2] + (s.all_head_size,)),)
    nat, fn = types.ModuleType('natten'), types.ModuleType('natten.functional'); fn.natten1dqkrpb = fn.natten1dav = fn.natten2dqkrpb = fn.natten2dav = None; nat.functional = fn; sys.modules.update({'natten': nat, 'natten.functional': fn})
    for n, q in (('allin1', 'allin1'), ('allin1.models', 'allin1/models')): k = types.ModuleType(n); k.__path__ = [os.path.join(d, q)]; sys.modules[n] = k
    from omegaconf import OmegaConf
    from allin1.models.allinone import AllInOne
    from allin1.models import dinat; dinat._NeighborhoodAttentionNd.forward = fwd
    r = np.random.RandomState(1); mk = lambda t: torch.from_numpy(np.clip(r.gamma(1.2, 0.6, (1, 4, t, 81)), 0, 3).astype(np.float32))
    for i, (n, sha) in enumerate(PARTS_SHA.items()): # по одной сети в файле: вместе они держат в памяти всё сразу — больше 10 ГБ
        c = torch.load(get('https://huggingface.co/taejunkim/allinone/resolve/main/' + n, n, sha), map_location='cpu', weights_only=False); m = AllInOne(OmegaConf.create(c['config'])); m.load_state_dict(c['state_dict'])
        class W(torch.nn.Module):
            def __init__(s): super().__init__(); s.m = m
            def forward(s, x): a = s.m(x); return a.logits_section, a.logits_function
        w = W().eval(); f = os.path.join(out, 'parts%d.onnx' % i); w.register_forward_pre_hook(lambda *_: memo.clear())
        with torch.inference_mode():
            torch.onnx.export(w, (mk(10240),), f, input_names=['spec'], output_names=['section', 'function'], opset_version=17, dynamo=False, dynamic_axes={'spec': {2: 't'}, 'section': {1: 't'}, 'function': {2: 't'}}); w.eval(); x = mk(13013); a = w(x)
        q = onnx.load(f)
        for z in q.graph.node: z.doc_string = ''
        onnx.save(q, f); e = max(float(np.abs(p.numpy() - q).max()) for p, q in zip(a, runs(f, {'spec': x.numpy()}))); print(f, ': разница с PyTorch', e, flush=True)
        if e > 0.02: raise SystemExit('parts: перевод в ONNX неточен')
PARTS_SHA = {'harmonix-fold0-0vra4ys2.pth': '0db596dfb0995f41d62f6267d76a9d54c046f1649bd35e1dbeca0c5f9a7b8acd', 'harmonix-fold1-3ozjhtsj.pth': '607b4864eaabccd4f6951410d5ea6676666ad1cfa6ce2e18bc99f3824b77c3b7', 'harmonix-fold2-gmgo0nsy.pth': '67c28ec7ca612d365e5fcb152f6530eb53e34c4303940afb30fd17a295c958a4', 'harmonix-fold3-i92b7m8p.pth': '446d05672b2669cdb7d9b8bbbc228a4f3592484335a7995cca89a744e3950ddc', 'harmonix-fold4-1bql5qo0.pth': '96327222ab9b33c005388b788ba602f529aa03cc4dde1c859c011f1004490493', 'harmonix-fold5-x4z5zeef.pth': 'c87f162a1090290bcbb863688746784919cf912c56744fb3d81a1a7dba3b114e', 'harmonix-fold6-x7t226rq.pth': '13e7e639bf30fcd3fa049ad863088773a4e57b06d7c68581385b3ef625c60688', 'harmonix-fold7-qwwskhg6.pth': 'b888b7fba95efa3d5a37ca013fe7efe2741621ea9ca335e6b2723e4fd0fade57'}

# ---------- точные модели (Свет-11): отдельный файл «Модели музыки», в установщик не входят (tools/packs.py) ----------
# веса — половинной точности (файл вдвое меньше), при загрузке разворачиваются в обычную; Shape и прочие вычисления размеров сворачиваются заранее
def half(path, skip=()):
    import onnxsim
    m, ok = onnxsim.simplify(onnx.load(path)); assert ok; g = m.graph; new = []
    for t in [t for t in g.initializer if t.data_type == T.FLOAT and np.prod(t.dims) >= 1024 and t.name not in skip]:
        w = nh.to_array(t); assert np.abs(w).max() < 65000, t.name; g.initializer.remove(t); g.initializer.append(nh.from_array(w.astype(np.float16), t.name + '_h')); new.append(h.make_node('Cast', [t.name + '_h'], [t.name], name=t.name + '_c', to=T.FLOAT))
    old = list(g.node); del g.node[:]; g.node.extend(new + old)
    for z in g.node: z.doc_string = ''
    onnx.checker.check_model(m); onnx.save(m, path)

# SCNet XL IHF (сеть — starrytong, обучение и веса — ZFTurbo; код — MIT, у весов отдельной строки нет: берём под ответственность автора, С-99).
# Шесть файлов по порядку: scnet_a (спектр → сжатое представление и три обхода), scnet_b0–3 (по два модуля), scnet_c (обратно в спектр дорожек, моно):
# одним файлом движок держит в памяти 5,6 ГБ вместо 2 (планировщик общей памяти), частями хватает и видеокарты на 4 ГБ.
XL = 'https://github.com/ZFTurbo/Music-Source-Separation-Training/releases/download/v1.0.15/'
def scnet():
    import torch, math, yaml, subprocess
    src = os.path.join(tmp, 'msst')
    if not os.path.exists(src): subprocess.run(['git', 'clone', '-q', '--depth', '1', 'https://github.com/ZFTurbo/Music-Source-Separation-Training', src], check=True)
    sys.path[0] = src; from models.scnet.scnet import SCNet
    L = type('L', (yaml.SafeLoader,), {}); L.add_constructor('tag:yaml.org,2002:python/tuple', lambda l, n: tuple(l.construct_sequence(n)))
    m = SCNet(**yaml.load(open(get(XL + 'config_musdb18_scnet_xl_more_wide_v5.yaml', 'scnet_xl.yaml', '54ddcb8aeeae85c8d0e148741e7d87b0fbd38bd21cffa5d59ba124fe1e672f40')), L)['model']); c = torch.load(get(XL + 'model_scnet_ep_36_sdr_10.0891.ckpt', 'scnet_xl.ckpt', 'ac25975f0f5704f3d1a3c3c251505b7a0f417a22eafe82773440ee4f7e14b74f'), map_location='cpu', weights_only=True); m.load_state_dict(c.get('state_dict', c.get('state', c))); m.eval()
    N = 476; n = np.arange(N); a = 2 * np.pi * np.arange(N // 2 + 1)[:, None] * n / N; q = 1 / math.sqrt(N); v = np.full(N // 2 + 1, 2.0); v[0] = v[-1] = 1; f4 = [torch.tensor(z, dtype=torch.float32) for z in ((np.cos(a) * q).T, (-np.sin(a) * q).T, np.cos(a) * q * v[:, None], -np.sin(a) * q * v[:, None])]
    class FC(torch.nn.Module): # преобразование Фурье по времени — умножением на готовую матрицу
        def __init__(s, ch, inv): super().__init__(); s.ch, s.inv = ch, inv; [s.register_buffer('ft_' + k, z) for k, z in zip('abcd', f4)]
        def forward(s, x): return x[:, :s.ch // 2] @ s.ft_c + x[:, s.ch // 2:] @ s.ft_d if s.inv else torch.cat([x @ s.ft_a, x @ s.ft_b], 1)
    sn = m.separation_net; fc = sn.feature_conversion; ln = []
    for i in range(len(fc)): fc[i] = FC(fc[i].channels, fc[i].inverse)
    class A(torch.nn.Module): # [1, 4 (лево re, im, право re, im), 2049, 476] → сжатое и три обхода
        def __init__(s): super().__init__(); s.m = m.encoder
        def forward(s, x):
            sk = []; ln.clear()
            for l in s.m: r = l(x); x = r[0]; sk.append(r[1]); ln.append(r[2:])
            return (x, *sk)
    class B(torch.nn.Module):
        def __init__(s, i): super().__init__(); s.d = torch.nn.ModuleList(sn.dp_modules[i:i + 2]); s.f = torch.nn.ModuleList(fc[i:i + 2])
        def forward(s, x):
            for d, f in zip(s.d, s.f): x = f(d(x))
            return x
    class C(torch.nn.Module): # → [4 дорожки, re/im, 2049, 476], моно
        def __init__(s): super().__init__(); s.m = m.decoder
        def forward(s, x, *sk):
            for i, (fu, su) in enumerate(s.m): x = su(fu(x, sk[2 - i]), *ln[2 - i])
            return x.reshape(4, 2, 2, 2049, N).mean(1)
    x = torch.randn(1, 4, 2049, N) * 0.2; ref = None; err = 0; k3 = ['s0', 's1', 's2']; cur = None
    for name, w, ins, outs in [('a', A(), ['spec'], ['x', *k3])] + [('b%d' % i, B(i * 2), ['x'], ['y']) for i in range(4)] + [('c', C(), ['x', *k3], ['stems'])]:
        f = os.path.join(out, 'scnet_%s.onnx' % name); w = w.eval(); inp = (x,) if name == 'a' else (cur[0],) if name[0] == 'b' else tuple(cur)
        with torch.inference_mode(): r = w(*[t.clone() for t in inp]); torch.onnx.export(w, tuple(t.clone() for t in inp), f, input_names=ins, output_names=outs, opset_version=17, dynamo=False)
        half(f, skip={t.name for t in onnx.load(f).graph.initializer if 'ft_' in t.name}); r = r if isinstance(r, tuple) else (r,); o = runs(f, {k: t.numpy() for k, t in zip(ins, inp)}); e = max(float(np.abs(p.numpy() - z).mean() / np.abs(p.numpy()).mean()) for p, z in zip(r, o)); err = max(err, e)
        print('scnet_' + name, os.path.getsize(f) >> 20, 'МБ; разница с PyTorch', e, flush=True); cur = list(r) if name == 'a' else [r[0], *cur[1:]]
    if err > 0.02: raise SystemExit('scnet: перевод в ONNX неточен')

# ADTOF Frame-RNN (Mickaël Zehren; перенос на PyTorch — xavriley): удары барабанов на барабанной дорожке, 100 кадров/с; CC BY-NC-SA 4.0
ADTOF_REV = '85c192e78f716ea0b111cc8a5ee4a8f6a3a4f8a9'
def adtof():
    import torch, types, subprocess
    src = os.path.join(tmp, 'adtof')
    if not os.path.exists(src): subprocess.run(['git', 'clone', '-q', 'https://github.com/xavriley/ADTOF-pytorch', src], check=True); subprocess.run(['git', '-C', src, 'checkout', '-q', ADTOF_REV], check=True)
    sys.path[0] = src + '/src'; pm = types.ModuleType('pretty_midi'); pm.PrettyMIDI = object; sys.modules.setdefault('pretty_midi', pm); import adtof_pytorch.model as M, adtof_pytorch.audio as Au; sys.modules.pop('pretty_midi', None)
    p = Au.create_adtof_processor(); m = M.create_frame_rnn_model(p.get_n_bins()).eval(); c = torch.load(src + '/src/adtof_pytorch/data/adtof_frame_rnn_pytorch_weights.pth', map_location='cpu', weights_only=True); m.load_state_dict(c['model_weights'], strict=True)
    F = p.get_n_bins(); f = os.path.join(out, 'adtof.onnx'); x = torch.rand(1, 900, F, 1) * 2
    with torch.inference_mode(): torch.onnx.export(m, (x,), f, input_names=['spec'], output_names=['hits'], opset_version=17, dynamo=False, dynamic_axes={'spec': {1: 't'}, 'hits': {1: 't'}}); y = torch.rand(1, 2317, F, 1) * 2; e = float(np.abs(m(y).numpy() - runs(f, {'spec': y.numpy()})[0]).max())
    print('adtof: полос', F, '; разница с PyTorch', e, flush=True)
    if e > 1e-3: raise SystemExit('adtof: перевод в ONNX неточен')

BASE, FINE = (spleeter, basicpitch, beats, parts), (scnet, adtof) # FINE — SVET_ONLY=scnet,adtof
for f in ([f for f in BASE + FINE if f.__name__ in os.environ['SVET_ONLY'].split(',')] if os.environ.get('SVET_ONLY') else BASE) if __name__ == '__main__' else (): f()
for f in sorted(os.listdir(out)) if __name__ == '__main__' else (): print(f, os.path.getsize(os.path.join(out, f)) // 1024, 'КБ', hashlib.sha256(open(os.path.join(out, f), 'rb').read()).hexdigest()[:16], flush=True)
