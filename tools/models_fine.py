# Точные модели разбора музыки (Свет-11): скачать у авторов, перевести в ONNX → папка; из неё tools/packs.py делает файл «Модели музыки».
# В установщик не входят: файл скачивают один раз и выбирают в программе. Условия авторов — windows/LICENSES.txt (часть моделей — только для некоммерческого использования).
# python3 tools/models_fine.py <куда>      Нужны: torch torchaudio numpy onnx onnxruntime onnxsim pyyaml omegaconf safetensors librosa einops transformers==4.51.1 x-transformers nnAudio muq
# SVET_ONLY=scnet,adtof — только эти
import importlib.util, os, sys
import numpy as np, onnx
from onnx import helper as h, numpy_helper as nh, TensorProto as T
_s = importlib.util.spec_from_file_location('svet_models', os.path.join(os.path.dirname(os.path.abspath(__file__)), 'models.py')); base = importlib.util.module_from_spec(_s); _s.loader.exec_module(base) # не «import models»: так же зовутся папки авторов
sys.path[:] = [p for p in sys.path if os.path.abspath(p or '.') != os.path.dirname(os.path.abspath(__file__))] # рядом лежит models.py — заслонил бы папки models авторов
get, runs, tmp = lambda *a: base.get(*a), base.runs, base.tmp; out = base.out

# веса — половинной точности (файл вдвое меньше), при загрузке разворачиваются в обычную; Shape и прочие вычисления размеров сворачиваются заранее
def half(path, skip=(), sim=True):
    m = onnx.load(path)
    if sim: import onnxsim; m, ok = onnxsim.simplify(m); assert ok
    g = m.graph; new = []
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
    sys.path.insert(0, src); from models.scnet.scnet import SCNet; sys.path.pop(0); [sys.modules.pop(k) for k in list(sys.modules) if k == 'models' or k.startswith('models.')]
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
    sys.path.insert(0, src + '/src'); pm = types.ModuleType('pretty_midi'); pm.PrettyMIDI = object; sys.modules.setdefault('pretty_midi', pm); import adtof_pytorch.model as M, adtof_pytorch.audio as Au; sys.modules.pop('pretty_midi', None)
    p = Au.create_adtof_processor(); m = M.create_frame_rnn_model(p.get_n_bins()).eval(); c = torch.load(src + '/src/adtof_pytorch/data/adtof_frame_rnn_pytorch_weights.pth', map_location='cpu', weights_only=True); m.load_state_dict(c['model_weights'], strict=True)
    F = p.get_n_bins(); f = os.path.join(out, 'adtof.onnx'); x = torch.rand(1, 900, F, 1) * 2
    with torch.inference_mode(): torch.onnx.export(m, (x,), f, input_names=['spec'], output_names=['hits'], opset_version=17, dynamo=False, dynamic_axes={'spec': {1: 't'}, 'hits': {1: 't'}}); y = torch.rand(1, 2317, F, 1) * 2; e = float(np.abs(m(y).numpy() - runs(f, {'spec': y.numpy()})[0]).max())
    print('adtof: полос', F, '; разница с PyTorch', e, flush=True)
    if e > 1e-3: raise SystemExit('adtof: перевод в ONNX неточен')

# SongFormer (ASLP-lab, CC BY 4.0) поверх MuQ (Tencent AI Lab; код — MIT, веса — CC BY-NC 4.0) и MusicFM (ByteDance, MIT): границы и вид частей по смеси.
# Пять файлов: muq_a, musicfm_a — [1, 128 полос дБ, T] → [1, T/4, 1024] (свёртки: видят ±16 кадров, поэтому длинное считается кусками — целиком семь минут просят 8 ГБ);
# muq_b, musicfm_b — десять слоёв из двенадцати, 25 кадров/с; songformer — четыре таких ответа рядом → границы и виды, 8,33 кадра/с.
# Внимание считается кусками по вопросам: на семи минутах целиком оно просит 7 ГБ на слой.
SF_REV, MFM_REV = '139b2aa3b14bd1c6d961d0994e9fc975f1ef7fd5', 'b83ebedb401bcef639b26b05c0c8bee1dc2dfe71'; HF = 'https://huggingface.co/'
def songformer():
    import torch, types, subprocess, math
    d = os.path.join(tmp, 'sf'); os.makedirs(d, exist_ok=True)
    for n, u, r in (('SongFormer', 'https://github.com/ASLP-lab/SongFormer', SF_REV), ('musicfm', 'https://github.com/minzwon/musicfm', MFM_REV)):
        if not os.path.exists(os.path.join(d, n)): subprocess.run(['git', 'clone', '-q', u, os.path.join(d, n)], check=True); subprocess.run(['git', '-C', os.path.join(d, n), 'checkout', '-q', r], check=True)
    import transformers.models.wav2vec2_conformer.modeling_wav2vec2_conformer as Q
    CUT = 24
    def att(q, hidden_states, attention_mask=None, relative_position_embeddings=None, output_attentions=False):
        z = q._apply_rotary_embedding(hidden_states, relative_position_embeddings); v = lambda x: x.reshape(1, -1, q.num_heads, q.head_size).transpose(1, 2); a, k, w = v(q.linear_q(z)) / math.sqrt(q.head_size), v(q.linear_k(z)).transpose(-1, -2), v(q.linear_v(hidden_states)); n = torch._shape_as_tensor(hidden_states)[1]
        at = [torch.div(n * i, CUT, rounding_mode='trunc') for i in range(CUT + 1)]; o = torch.cat([torch.softmax(a[:, :, at[i]:at[i + 1]] @ k, -1) @ w for i in range(CUT)], 2)
        return q.linear_out(o.transpose(1, 2).reshape(1, -1, q.num_heads * q.head_size)), None
    Q.Wav2Vec2ConformerSelfAttention.forward = att
    class Front(torch.nn.Module):
        def __init__(s, m): super().__init__(); s.c = m.conv; s.mean, s.std = float(m.stat['melspec_2048_mean']), float(m.stat['melspec_2048_std'])
        def forward(s, x): return s.c((x - s.mean) / s.std)
    class Body(torch.nn.Module):
        def __init__(s, m): super().__init__(); s.l = torch.nn.ModuleList(list(m.conformer.layers)[:10]); s.e = m.conformer.embed_positions
        def forward(s, h):
            t = torch.arange(torch._shape_as_tensor(h)[1]).to(torch.float32); f = t[:, None] * s.e.inv_freq[None]; f = torch.cat([f, f], -1); r = torch.stack([f.cos()[:, None, None], f.sin()[:, None, None]])
            for l in s.l: h = l(h, attention_mask=None, relative_position_embeddings=r, output_attentions=False)[0]
            return h
    from muq import MuQ
    sys.path.insert(0, d); from musicfm.model.musicfm_25hz import MusicFM25Hz
    R = np.random.RandomState(1); mel = lambda t: torch.from_numpy((R.randn(1, 128, t) * 12 + 5).astype(np.float32)); sizes = {}
    def one(name, mk):
        m = mk().eval(); fr, bo = Front(m).eval(), Body(m).eval(); f, g = (os.path.join(out, name + k + '.onnx') for k in ('_a', '_b')); x = mel(3000)
        with torch.inference_mode():
            h_ = fr(x); torch.onnx.export(fr, (x,), f, input_names=['db'], output_names=['h'], opset_version=17, dynamo=False, dynamic_axes={'db': {2: 't'}, 'h': {1: 'u'}}); half(f, sim=False); torch.onnx.export(bo, (h_,), g, input_names=['h'], output_names=['emb'], opset_version=17, dynamo=False, dynamic_axes={'h': {1: 'u'}, 'emb': {1: 'u'}}); half(g, sim=False)
            x = mel(4408); h2 = fr(x); y = bo(h2).numpy(); z = runs(g, {'h': runs(f, {'db': x.numpy()})[0]})[0]; o = m.conformer(h2, output_hidden_states=True)['hidden_states'][min(10, len(m.conformer.layers))].numpy(); cut = torch.cat([fr(x[..., :2016])[:, :500], fr(x[..., 1984:])[:, 4:]], 1); e3 = float((cut - h2).abs().max())
        e, e2 = float(np.abs(y - z).mean() / np.abs(y).mean()), float(np.abs(y - o).mean() / np.abs(o).mean()); print(name, os.path.getsize(f) >> 20, '+', os.path.getsize(g) >> 20, 'МБ; разница с PyTorch', e, '; с исходным счётом', e2, '; кусками', e3, y.shape, flush=True)
        if max(e, e2) > 0.02 or e3 > 1e-3 or z.shape != y.shape: raise SystemExit(name + ': перевод в ONNX неточен')
    one('muq', lambda: MuQ.from_pretrained('OpenMuQ/MuQ-large-msd-iter', revision=MUQ_REV).model)
    one('musicfm', lambda: MusicFM25Hz(is_flash=False, stat_path=get(HF + 'minzwon/MusicFM/resolve/main/msd_stats.json', 'msd_stats.json', None), model_path=get(HF + 'minzwon/MusicFM/resolve/main/pretrained_msd.pt', 'pretrained_msd.pt', None)))
    ev = types.ModuleType('msaf.eval'); ev.compute_results = None; sys.modules['msaf'] = types.ModuleType('msaf'); sys.modules['msaf.eval'] = ev; sys.path.insert(0, os.path.join(d, 'SongFormer/src/SongFormer'))
    from omegaconf import OmegaConf; from safetensors.torch import load_file; from models.SongFormer import Model
    m = Model(OmegaConf.load(os.path.join(d, 'SongFormer/src/SongFormer/configs/SongFormer.yaml'))); c = load_file(get(HF + 'ASLP-lab/SongFormer/resolve/main/SongFormer.safetensors', 'SongFormer.safetensors', None)); m.load_state_dict({k[10:]: v for k, v in c.items() if k.startswith('ema_model.')} or c); m.eval(); torch.backends.mha.set_fastpath_enabled(False)
    class Head(torch.nn.Module): # набор «как у SongForm-HX» (5), первые восемь видов: intro verse chorus bridge inst outro silence intchorus
        def __init__(s): super().__init__(); s.m = m
        def forward(s, e): z = m.down_sample_conv(m.input_norm(m.mixed_win_downsample(e))); z = z + m.dataset_class_prefix(torch.tensor([5])).unsqueeze(1); z = m.transformer(x=z, src_key_padding_mask=None); return m.boundary_head(z)[0, :, 0], m.function_head(z)[0, :, :8]
    w = Head().eval(); f = os.path.join(out, 'songformer.onnx'); x = torch.randn(1, 750, 4096)
    with torch.inference_mode(): torch.onnx.export(w, (x,), f, input_names=['emb'], output_names=['edge', 'kind'], opset_version=17, dynamo=False, dynamic_axes={'emb': {1: 't'}, 'edge': {0: 'u'}, 'kind': {0: 'u'}}); half(f, sim=False); x = torch.randn(1, 1637, 4096); y = w(x)
    z = runs(f, {'emb': x.numpy()}); e = max(float(np.abs(p.numpy() - q).max()) for p, q in zip(y, z)); print('songformer', os.path.getsize(f) >> 20, 'МБ; разница с PyTorch', e, [q.shape for q in z], flush=True)
    if e > 0.1: raise SystemExit('songformer: перевод в ONNX неточен')
MUQ_REV = 'main'

if __name__ == '__main__':
    for f in (scnet, adtof, songformer):
        if os.environ.get('SVET_ONLY') and f.__name__ not in os.environ['SVET_ONLY'].split(','): continue
        f()
    for f in sorted(os.listdir(out)): print(f, os.path.getsize(os.path.join(out, f)) >> 10, 'КБ', flush=True)
