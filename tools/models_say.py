# Модели «Голоса помощника» (Свет-15): скачать у авторов, перевести в ONNX → папка; из неё tools/packs.py делает файл «Голос помощника» (релиз models-1).
# Голос автора (.pth, .index) сюда не входит и не публикуется: его подключает она сама. Условия — windows/LICENSES-VOICE.txt (Silero — только некоммерческое использование).
# python3 tools/models_say.py <куда>      Нужны: torch numpy onnx onnxruntime transformers==4.51.1 torchcrepe (без зависимостей)
import hashlib, io, json, os, sys, urllib.request, zipfile
import numpy as np, onnx
from onnx import helper as h, numpy_helper as nh, TensorProto as T
out = sys.argv[1] if len(sys.argv) > 1 else 'say'; tmp = os.environ.get('TMPDIR', '/tmp') + '/svet-say'; os.makedirs(out, exist_ok=True); os.makedirs(tmp, exist_ok=True)
to = lambda n: os.path.join(out, n)
def get(url, name, sha):
    p = os.path.join(tmp, name)
    if not os.path.exists(p):
        for k in range(4):
            try: urllib.request.urlretrieve(url, p + '.part'); os.replace(p + '.part', p); break
            except Exception as e:
                if k == 3: raise
                print('ещё раз:', name, e, flush=True)
    d = hashlib.sha256(open(p, 'rb').read()).hexdigest(); print(name, os.path.getsize(p) >> 20, 'МБ', d, flush=True)
    if sha and d != sha: raise SystemExit('отпечаток не сошёлся: ' + name)
    return p
# веса — половинной точности: файл вдвое меньше; при загрузке движок сам разворачивает их в обычную
def half(src, dst):
    m = onnx.load(src); g = m.graph; new = []
    for t in [t for t in g.initializer if t.data_type == T.FLOAT and np.prod(t.dims) >= 1024]:
        w = nh.to_array(t)
        if np.abs(w).max() > 65000: continue
        g.initializer.remove(t); g.initializer.append(nh.from_array(w.astype(np.float16), t.name + '_h')); new.append(h.make_node('Cast', [t.name + '_h'], [t.name], to=T.FLOAT))
    old = list(g.node); del g.node[:]; g.node.extend(new + old); onnx.save(m, dst); print(os.path.basename(dst), os.path.getsize(dst) >> 20, 'МБ', flush=True)
def same(path, feeds, want, tol): # ONNX считает то же, что PyTorch
    import onnxruntime as ort
    s = ort.InferenceSession(path, providers=['CPUExecutionProvider']); r = s.run(None, feeds)
    for a, b in zip(r, want): e = float(np.abs(a - b).max() / (np.abs(b).max() + 1e-9)); print(os.path.basename(path), a.shape, 'расхождение', f'{e:.1e}', flush=True); assert e < tol, path

# Silero TTS v5.6 (snakers4, CC BY-NC-SA 4.0) — перевод в ONNX github.com/some1-in-here/silero-tts-onnx; ударения — silero-stress (MIT), таблицы — оттуда же
SO = 'https://github.com/some1-in-here/silero-tts-onnx/releases/download/v0.5.0/silero_onnx_models.zip'; SD = 'https://raw.githubusercontent.com/some1-in-here/silero-tts-onnx/v0.5.0/silero_onnx/data/'
def silero():
    z = zipfile.ZipFile(get(SO, 'silero.zip', '')); print({i.filename: hashlib.sha256(z.read(i)).hexdigest()[:16] for i in z.infolist()})
    for a, b in dict(acoustic_v5_6_ru='acoustic', dur_predictor_v5_6_ru='dur', pitch_predictor_v5_6_ru='pitch', vocoder_v5_6_ru='vocoder', silero_stress='stress', ngram_core='ngram').items():
        p = os.path.join(tmp, b + '.onnx'); open(p, 'wb').write(z.read(a + '.onnx')); half(p, to(b + '.onnx'))
    for n in ('exceptions', 'homodict', 'ngrams', 'phrases', 'speakers', 'symbols', 'tokenizer'): j = json.load(open(get(SD + n + '.json', n + '.json', ''), encoding='utf-8')); json.dump(j, open(to(n + '.json'), 'w', encoding='utf-8'), ensure_ascii=False, separators=(',', ':'))

# ContentVec — слух RVC (auspicious3000/contentvec, MIT); веса — из хранилища RVC-Project (lj1995/VoiceConversionWebUI, MIT)
HF = 'https://huggingface.co/lj1995/VoiceConversionWebUI/resolve/main/'
def contentvec():
    import torch; from transformers import HubertModel, HubertConfig
    d = os.path.join(tmp, 'hub'); os.makedirs(d, exist_ok=True)
    for n in ('config.json', 'pytorch_model.bin'): p = get(HF + 'hubert_base/' + n, 'hub-' + n, ''); q = os.path.join(d, n); os.path.exists(q) or os.link(p, q)
    sd = torch.load(os.path.join(d, 'pytorch_model.bin'), map_location='cpu', weights_only=True); c = HubertConfig.from_pretrained(d); c._attn_implementation = 'eager'; m = HubertModel.from_pretrained(d, config=c).eval()
    pw = [k for k in sd if 'final_proj' in k]; print('слоёв', c.num_hidden_layers, 'ширина', c.hidden_size, 'final_proj', pw, flush=True); pr = None
    if pw: k = pw[0].rsplit('.', 1)[0]; pr = torch.nn.Linear(c.hidden_size, sd[k + '.weight'].shape[0]); pr.load_state_dict({'weight': sd[k + '.weight'], 'bias': sd[k + '.bias']})
    class Ear(torch.nn.Module):
        def __init__(s): super().__init__(); s.m, s.pr = m, pr
        def forward(s, x): r = s.m(x, output_hidden_states=True).hidden_states; return (r[12], s.pr(r[9])) if s.pr else r[12]
    e = Ear().eval(); e.requires_grad_(False); x = torch.randn(1, 32000) * 0.1; p = os.path.join(tmp, 'contentvec.onnx'); names = ['v2'] + (['v1'] if pr else [])
    with torch.no_grad(): torch.onnx.export(e, x, p, input_names=['x'], output_names=names, dynamic_axes=dict(x={1: 'n'}, **{k: {1: 't'} for k in names}), opset_version=17, dynamo=False)
    half(p, to('contentvec.onnx')); y = torch.randn(1, 51200) * 0.1
    with torch.no_grad(): w = e(y)
    same(to('contentvec.onnx'), {'x': y.numpy()}, [z.numpy() for z in (w if pr else [w])], 2e-2)

# RMVPE — высота тона (yxlllc и RVC-Boss; веса — из того же хранилища, MIT)
def rmvpe():
    p = get(HF + 'rmvpe.onnx', 'rmvpe-src.onnx', ''); m = onnx.load(p); print('rmvpe', [(i.name, [d.dim_param or d.dim_value for d in i.type.tensor_type.shape.dim]) for i in list(m.graph.input) + list(m.graph.output)], 'opset', m.opset_import[0].version); half(p, to('rmvpe.onnx'))
    import onnxruntime as ort; a, b = (ort.InferenceSession(q, providers=['CPUExecutionProvider']) for q in (p, to('rmvpe.onnx'))); x = np.random.default_rng(1).normal(size=(1, 128, 96)).astype('float32') - 5; n = a.get_inputs()[0].name; u, v = a.run(None, {n: x})[0], b.run(None, {n: x})[0]; print('rmvpe', u.shape, 'расхождение', np.abs(u - v).max()); assert np.abs(u - v).max() < 2e-2

# CREPE full — второй способ высоты (marl/crepe, MIT; веса PyTorch — torchcrepe, M. Morrison, MIT)
def crepe():
    import torch, torchcrepe
    m = torchcrepe.Crepe('full'); m.load_state_dict(torch.load(os.path.join(os.path.dirname(torchcrepe.__file__), 'assets', 'full.pth'), map_location='cpu', weights_only=True)); m.eval().requires_grad_(False); x = torch.randn(3, 1024); p = os.path.join(tmp, 'crepe.onnx')
    with torch.no_grad(): torch.onnx.export(m, x, p, input_names=['x'], output_names=['p'], dynamic_axes=dict(x={0: 'n'}, p={0: 'n'}), opset_version=17, dynamo=False); half(p, to('crepe.onnx')); y = torch.randn(5, 1024); same(to('crepe.onnx'), {'x': y.numpy()}, [m(y).numpy()], 2e-2)

for f in (silero, contentvec, rmvpe, crepe):
    if os.environ.get('SVET_ONLY', f.__name__).split(',').count(f.__name__): print('—', f.__name__, flush=True); f()
