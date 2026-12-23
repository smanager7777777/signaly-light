# Модели нейросетевого разбора: скачать у авторов, проверить отпечаток, перевести в ONNX → windows/models/.
# Делает GitHub Actions (задание models); программа для Windows получает их внутри установщика, сеть ей не нужна.
# python3 tools/models.py [куда]      Нужны: numpy onnx tensorflow-cpu, а для долей — torch, torchaudio, beat-this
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

# ---------- Beat This! small0 (CPJKU, MIT: код и веса — README авторов) ----------
def beats():
    import torch
    from beat_this.inference import load_model
    p = get('https://cloud.cp.jku.at/public.php/dav/files/7ik4RrBKTS273gp/small0.ckpt', 'small0.ckpt', os.environ.get('SVET_BEATS_SHA', BEATS_SHA))
    m = load_model(p, 'cpu').eval()
    class W(torch.nn.Module):
        def __init__(s): super().__init__(); s.m = m
        def forward(s, x): r = s.m(x); return r['beat'], r['downbeat']
    x = torch.rand(1, 1500, 128) * 5; f = os.path.join(out, 'beats.onnx')
    with torch.inference_mode(): a = W()(x)
    torch.onnx.export(W(), (x,), f, input_names=['spect'], output_names=['beat', 'downbeat'], opset_version=17, dynamo=False)
    import onnxruntime as o; b = o.InferenceSession(f, providers=['CPUExecutionProvider']).run(None, {'spect': x.numpy()})
    d = max(float(np.abs(p1.numpy() - p2).max()) for p1, p2 in zip(a, b)); print('beats: разница с PyTorch', d, flush=True)
    if d > 0.02: raise SystemExit('beats: перевод в ONNX неточен')
BEATS_SHA = '6074be2c4d490c5f6101fcc374a1ec72ae93456e23bb6019783b849f5dc7d47b'

for f in (spleeter, basicpitch, beats):
    if os.environ.get('SVET_ONLY') and f.__name__ not in os.environ['SVET_ONLY'].split(','): continue
    f()
for f in sorted(os.listdir(out)): print(f, os.path.getsize(os.path.join(out, f)) // 1024, 'КБ', hashlib.sha256(open(os.path.join(out, f), 'rb').read()).hexdigest()[:16], flush=True)
