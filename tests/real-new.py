# Новые модели на настоящих записях (Свет-11): SCNet XL IHF, Masked-Diffusion Beat This, SongFormer (MuQ, MusicFM), ADTOF, RMVPE — на PyTorch, как у авторов.
# python3 tests/real-new.py <папка с songs.json и wav> <папка весов> <папка исходников> → рядом с wav: <id>.json (ответы сетей) и <id>.<дорожка>.f32 (моно, 44,1 кГц)
# Только для меры (real.yml): ничего из записей нигде не хранится. ONLY=sep,md,sf,adt,f0 — только эти.
import base64, json, math, os, sys, time, types, zlib
import numpy as np, torch
d, W, S = map(os.path.abspath, sys.argv[1:4]); ONLY = set(os.environ.get('ONLY', 'sep,md,sf,adt,f0').split(',')); torch.set_num_threads(int(os.environ.get('THREADS', os.cpu_count() or 2)))
q8 = lambda a, k: base64.b64encode(np.clip(np.round(np.asarray(a, np.float32) * k), -127, 127).astype(np.int8).tobytes()).decode()
def rd(p):
    import soundfile as sf
    x, sr = sf.read(p, dtype='float32', always_2d=True); assert sr == 44100; return x.T if x.shape[1] == 2 else np.repeat(x.T, 2, 0)
def res(x, a, b): import soxr; return soxr.resample(x, a, b).astype(np.float32)

# ---------- разделение: SCNet XL IHF (ZFTurbo), куски по 11 с, шаг — три четверти ----------
class Sep:
    def __init__(s, name='scnet_xl', step=0.75):
        import yaml
        sys.path.insert(0, S + '/msst'); from models.scnet.scnet import SCNet
        L = type('L', (yaml.SafeLoader,), {}); L.add_constructor('tag:yaml.org,2002:python/tuple', lambda l, n: tuple(l.construct_sequence(n)))
        s.m = SCNet(**yaml.load(open(f'{W}/{name}.yaml'), L)['model']); c = torch.load(f'{W}/{name}.ckpt', map_location='cpu', weights_only=True); s.m.load_state_dict(c.get('state_dict', c.get('state', c))); s.m.eval(); s.C = 485100; s.step = int(s.C * step); sys.path.pop(0)
        for k in [k for k in sys.modules if k == 'models' or k.startswith('models.')]: del sys.modules[k]
    def __call__(s, x):
        n = x.shape[1]; pad = s.C - s.step; x = np.pad(x, ((0, 0), (pad, pad))); N = x.shape[1]; out = np.zeros((4, N), np.float32); w = np.zeros(N, np.float32); f = np.minimum(1, (np.minimum(np.arange(s.C), np.arange(s.C)[::-1]) + 1) / pad).astype(np.float32); a = 0
        while a < N - pad:
            c = x[:, a:a + s.C]; k = c.shape[1]; y = s.m(torch.from_numpy(np.pad(c, ((0, 0), (0, s.C - k))))[None])[0].mean(1).numpy(); out[:, a:a + k] += y[:, :k] * f[:k]; w[a:a + k] += f[:k]; a += s.step
        return dict(zip(['drums', 'bass', 'other', 'vocals'], (out / np.maximum(w, 1e-6))[:, pad:pad + n]))

# ---------- доли: Masked-Diffusion Beat This; у песен — сеть, которая этой песни не слышала ----------
class MD:
    def __init__(s):
        import md_beat_this.inference as I, md_beat_this.diffusion as D, md_beat_this.preprocessing as P
        s.I, s.D, s.P, s.m = I, D, P, {}; s.spec = P.LogMelSpect(); s.last = None; e = D.ensemble_logits
        def keep(models, spect, tokens): s.last = e(models, spect, tokens); return s.last
        D.ensemble_logits = keep
    def __call__(s, mono44, name):
        I, D, P = s.I, s.D, s.P
        if name not in s.m: s.m = {name: I.load_models(f'{W}/md_{name}.ckpt')}
        x = res(mono44, 44100, 22050); a, b = P.rms_trim_bounds(x); sp = s.spec(torch.tensor(x[a:b])); C, O = I.CHUNK_SIZE, I.OVERLAP; ch, st = I.split_piece(sp, C, I.BORDER_SIZE, O, C); pr, lg = [], []
        for i, c in enumerate(ch):
            pf = None if not i else tuple(p[st[i] - st[i - 1]:C - I.DISCARD] for p in pr[-1]); pr.append(D.unmask(s.m[name], c.unsqueeze(0), 8, prefix=pf)); lg.append((s.last['beat'], s.last['downbeat']))
        agg = lambda l, i: I.aggregate_prediction([p[i] for p in l], st, len(sp), C, I.BORDER_SIZE, O).numpy()
        return {'t0': a / 22050 * 1000, 'fps': 50, 'beat': q8(agg(lg, 0), 8), 'down': q8(agg(lg, 1), 8), 'b': np.nonzero(agg(pr, 0))[0].tolist(), 'd': np.nonzero(agg(pr, 1))[0].tolist()}

# ---------- части: SongFormer поверх MuQ и MusicFM (окна 30 и 420 с) ----------
class SF:
    def __init__(s):
        import transformers.models.wav2vec2_conformer.modeling_wav2vec2_conformer as Q
        def att(q, hidden_states, attention_mask=None, relative_position_embeddings=None, output_attentions=False): # то же внимание, но кусками: на 7 минутах обычное просит больше 10 ГБ
            B, T, _ = hidden_states.shape; z = q._apply_rotary_embedding(hidden_states, relative_position_embeddings) if q.position_embeddings_type == 'rotary' else hidden_states; v = lambda x: x.view(B, T, q.num_heads, q.head_size).transpose(1, 2)
            return q.linear_out(torch.nn.functional.scaled_dot_product_attention(v(q.linear_q(z)), v(q.linear_k(z)), v(q.linear_v(hidden_states))).transpose(1, 2).reshape(B, T, -1)), None
        Q.Wav2Vec2ConformerSelfAttention.forward = att
        class Skip(torch.nn.Module):
            def forward(s, hidden_states, *a, **k): return (hidden_states, None)
        from muq import MuQ
        sys.path.insert(0, S); from musicfm.model.musicfm_25hz import MusicFM25Hz
        s.muq = MuQ.from_pretrained('OpenMuQ/MuQ-large-msd-iter').eval(); s.mfm = MusicFM25Hz(is_flash=False, stat_path=W + '/msd_stats.json', model_path=W + '/pretrained_msd.pt').eval()
        for c in [m.conformer for m in (*s.muq.modules(), *s.mfm.modules()) if hasattr(m, 'conformer') and hasattr(m.conformer, 'layers')]: c.layers = torch.nn.ModuleList(list(c.layers)[:10] + [Skip()]) # нужен ответ десятого слоя из двенадцати
        ev = types.ModuleType('msaf.eval'); ev.compute_results = None; sys.modules['msaf'] = types.ModuleType('msaf'); sys.modules['msaf.eval'] = ev; sys.path.insert(0, S + '/SongFormer/src/SongFormer')
        from omegaconf import OmegaConf; from safetensors.torch import load_file; from models.SongFormer import Model
        s.net = Model(OmegaConf.load(S + '/SongFormer/src/SongFormer/configs/SongFormer.yaml')); c = load_file(W + '/SongFormer.safetensors'); s.net.load_state_dict({k[len('ema_model.'):]: v for k, v in c.items() if k.startswith('ema_model.')} or c); s.net.eval()
    def ssl(s, x): x = torch.from_numpy(x)[None]; return s.mfm.get_predictions(x)[1][10], s.muq(x, output_hidden_states=True)['hidden_states'][10]
    def __call__(s, mono44):
        x = res(mono44, 44100, 24000); R = 24000; B, F = [], []
        for a in range(0, len(x), 420 * R):
            c = x[a:a + 420 * R]
            if len(c) < 2 * R: break
            big = s.ssl(c); sm = [s.ssl(c[i:i + 30 * R]) for i in range(0, len(c), 30 * R) if len(c[i:i + 30 * R]) > 1024]; e = [torch.cat([q[0] for q in sm], 1), torch.cat([q[1] for q in sm], 1), big[0], big[1]]; n = min(q.shape[1] for q in e); e = torch.cat([q[:, :n] for q in e], -1)
            m = s.net; z = m.down_sample_conv(m.input_norm(m.mixed_win_downsample(e))); z = m.AddFuse(x=z, cond=m.dataset_class_prefix(torch.tensor([5])).unsqueeze(1).expand(z.size(0), 1, -1)); z = m.transformer(x=z, src_key_padding_mask=None); F.append(m.function_head(z)[0, :, :8].numpy()); B.append(m.boundary_head(z).squeeze(-1)[0].numpy())
        return {'fps': 8.333, 'b': q8(np.concatenate(B), 10), 'f': [q8(v, 6) for v in np.concatenate(F).T]} # виды: intro verse chorus bridge inst outro silence intchorus

# ---------- удары: ADTOF Frame-RNN, 100 кадров/с: бочка, малый, томы, хай-хэт, тарелки ----------
class ADT:
    def __init__(s):
        sys.path.insert(0, S + '/ADTOF-pytorch/src'); pm = types.ModuleType('pretty_midi'); pm.PrettyMIDI = object; sys.modules.setdefault('pretty_midi', pm); import adtof_pytorch.model as M, adtof_pytorch.audio as A; sys.modules.pop('pretty_midi', None) # пустышка дальше мешает transformers
        s.p = A.create_adtof_processor(); s.m = M.create_frame_rnn_model(s.p.get_n_bins()); s.m.eval(); c = torch.load(S + '/ADTOF-pytorch/src/adtof_pytorch/data/adtof_frame_rnn_pytorch_weights.pth', map_location='cpu', weights_only=True); s.m.load_state_dict(c['model_weights'], strict=True)
    def __call__(s, mono44):
        f = s.p.apply_filterbank(s.p.compute_stft(mono44)).T; y = s.m(torch.from_numpy(f)[None, :, :, None])[0].numpy(); return [q8(v, 127) for v in y.T]

# ---------- высота голоса: RMVPE, 100 кадров/с ----------
class F0:
    def __init__(s):
        pk = types.ModuleType('src'); pk.__path__ = [S + '/RMVPE/src']; sys.modules['src'] = pk; from src.model import E2E0; from src.spec import MelSpectrogram; from src.constants import N_MELS, SAMPLE_RATE, WINDOW_LENGTH, MEL_FMIN, MEL_FMAX
        s.m = E2E0(4, 1, (2, 2)); c = torch.load(W + '/rmvpe.pt', map_location='cpu', weights_only=True); s.m.load_state_dict(c.get('model', c)); s.m.eval(); s.mel = MelSpectrogram(N_MELS, SAMPLE_RATE, WINDOW_LENGTH, 160, None, MEL_FMIN, MEL_FMAX)
    def __call__(s, mono44):
        x = torch.from_numpy(res(mono44, 44100, 16000))[None]; m = s.mel(x, center=True); n = m.shape[-1]; m = torch.nn.functional.pad(m, (0, 32 * ((n - 1) // 32 + 1) - n), mode='constant'); h = []
        for a in range(0, m.shape[-1], 6400): h.append(s.m(m[..., max(0, a - 320):a + 6400])[0, (320 if a else 0):].numpy()) # кусками: память
        h = np.concatenate(h)[:n]; k = h.argmax(1); v = h.max(1); c = np.arange(360) * 20 + 1997.3794084376191; g = np.zeros(n)
        for i in range(n): a, b = max(0, k[i] - 4), min(360, k[i] + 5); w = h[i, a:b]; g[i] = (w * c[a:b]).sum() / max(1e-9, w.sum())
        midi = 69 + 12 * np.log2(10 * 2 ** (g / 1200) / 440); return {'fps': 100, 'm': base64.b64encode(np.round(midi * 100).astype('<i2').tobytes()).decode(), 'v': q8(v, 127)}

with torch.inference_mode():
    songs = json.load(open(d + '/songs.json')); T = {}
    def mk(k, f):
        if k in ONLY and k not in T:
            t = time.time(); T[k] = None
            try: T[k] = f()
            except Exception as e: import traceback; print('загрузка', k, 'ОШИБКА', repr(e)[:300]); traceback.print_exc()
            print('загрузка', k, round(time.time() - t, 1), 'с', flush=True)
        return T.get(k)
    for g in songs:
        o = {'id': g['id'], 'sec': {}}; x = rd(g['wav']); mono = x.mean(0)
        def run(k, f):
            t = time.time()
            try: r = f()
            except Exception as e: import traceback; print(g['id'], k, 'ОШИБКА', repr(e)[:300]); traceback.print_exc(); r = None
            o['sec'][k] = round(time.time() - t, 1); return r
        old = {k: f"{d}/{g['id']}.{k}.f32" for k in ('drums', 'bass', 'other', 'vocals')}; st = run('sep', lambda: T['sep'](x)) if mk('sep', Sep) else {k: np.fromfile(p, '<f4') for k, p in old.items()} if all(map(os.path.exists, old.values())) else None
        if st and 'sep' in ONLY:
            for k, v in st.items(): v.astype('<f4').tofile(old[k])
        if mk('md', MD): o['md'] = run('md', lambda: T['md'](mono, 'run1' if g.get('mdfold') is None else 'fold%d' % g['mdfold']))
        if mk('adt', ADT):
            o['adt'] = run('adt', lambda: T['adt'](mono))
            if st: o['adtd'] = run('adtd', lambda: T['adt'](st['drums']))
        if mk('f0', F0) and st: o['f0'] = run('f0', lambda: T['f0'](st['vocals'])); o['f0b'] = run('f0b', lambda: T['f0'](st['bass']))
        if mk('sf', SF): o['sf'] = run('sf', lambda: T['sf'](mono))
        import resource; o['mem'] = round(resource.getrusage(resource.RUSAGE_SELF).ru_maxrss / 1048576, 1); json.dump(o, open(f"{d}/{g['id']}.json", 'w')); print(g['id'], round(x.shape[1] / 44100), 'с', o['sec'], 'память', o['mem'], 'ГБ', flush=True)
