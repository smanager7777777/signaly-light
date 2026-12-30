# Модель по кусочкам: каждый слой (или несколько подряд) — отдельным файлом с верным входом и ответом процессора: python3 tests/gpu/cuts.py <модель.onnx> <вход.bin> <1,256,156,476> <куда> <имя>
# Печатает строки списка для warp.exe
import sys, os, numpy as np, onnx, onnxruntime as ort
from onnx import utils
f, xb, dims, out, tag = sys.argv[1:6]; os.makedirs(out, exist_ok=True); m = onnx.shape_inference.infer_shapes(onnx.load(f)); g = m.graph; init = {t.name for t in g.initializer}
for n in g.node:
    if n.op_type in ('Constant', 'Cast') and all(i in init for i in n.input): init |= set(n.output)
val = {g.input[0].name: np.fromfile(xb, np.float32).reshape([int(x) for x in dims.split(',')])}; ex = utils.Extractor(m); big = ('LSTM', 'InstanceNormalization', 'Gemm', 'MatMul', 'Conv', 'ConvTranspose')
def path(k): return os.path.join(out, tag + '_%d.bin' % list(val).index(k))
[v.tofile(path(k)) for k, v in list(val.items())]; done = set(); k = 0
todo = [n for n in g.node if n.output[0] not in init]; last = None
for n in todo:
    ins = [i for i in n.input if i and i not in init]
    if any(i not in val for i in ins): continue
    if n.op_type == 'Shape': continue
    p = os.path.join(out, tag + '_%02d.onnx' % k); sub = ex.extract_model(ins, [n.output[0]]); onnx.save(sub, p); r = ort.InferenceSession(p, providers=['CPUExecutionProvider']).run(None, {i: val[i] for i in ins})[0]
    if r.dtype != np.float32: continue
    val[n.output[0]] = r; r.tofile(path(n.output[0]))
    if n.op_type in big or n.op_type in ('Slice', 'ReduceMean', 'Split', 'Div', 'Erf'): print('%s_%02d %s %s|%s|99|1|%s|%s' % (tag, k, n.op_type, 'x'.join(map(str, val[ins[0]].shape)), p, ';'.join('%s=%s=%s' % (i, path(i), ','.join(map(str, val[i].shape))) for i in ins), '%s=%s' % (n.output[0], path(n.output[0]))))
    k += 1
    if k > int(os.environ.get('CUTS', '60')): break
