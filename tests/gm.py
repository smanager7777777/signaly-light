# Те же выдуманные треки (tests/tracks.js) настоящими тембрами: MIDI-инструменты из SoundFont + mp3 128 кбит/с туда и обратно.
# Для меры разбора, в программу не входит. node tests/tracks-out.js <папка>; python3 tests/gm.py <папка>
import json, sys, glob, os, subprocess, wave, tarfile, numpy as np, tinysoundfont as T
d = sys.argv[1]; sf = glob.glob(d + '/**/*.sf2', recursive=True)
if not sf:
    subprocess.run([sys.executable, '-m', 'pip', 'download', 'pretty_midi==0.2.11.post0', '--no-deps', '--no-binary', ':all:', '-d', d, '-q'], check=True)
    with tarfile.open(glob.glob(d + '/pretty_midi*.tar.gz')[0]) as t: t.extractall(d, filter='data')
    sf = glob.glob(d + '/**/*.sf2', recursive=True)
PROG = {'house': (38, 89, 81, 52), 'pop': (33, 4, 26, 53), 'rock': (34, 30, 29, 54), 'ballad': (32, 0, 73, 52), 'waltz': (32, 48, 40, 52), 'change': (33, 16, 65, 53), 'dnb': (39, 90, 80, 52)}
CH = dict(bass=0, chord=1, lead=2, vocal=3); FORCE = dict(chord=80, lead=105, vocal=110, bass=110)
for f in sorted(glob.glob(d + '/*.json')):
    name = os.path.basename(f)[:-5]
    if name not in PROG: continue
    c = json.load(open(f)); sr = 44100; s = T.Synth(samplerate=sr); i = s.sfload(sf[0])
    for ch, p in enumerate(PROG[name]): s.program_select(ch, i, 0, p)
    s.program_select(9, i, 128, 0); ev = []
    for n in c['notes']:
        ch = CH.get(n['tr'], 9); v = int(max(1, min(127, n['v'] * FORCE.get(n['tr'], 115)))); ev += [(n['t'], 1, ch, int(n['p']), v), (n['t'] + max(60, n['d']), 0, ch, int(n['p']), 0)]
    ev.sort(); out, pos, N = [], 0, int(c['len'] / 1000 * sr)
    gen = lambda k: out.append(np.frombuffer(bytes(s.generate(k)), dtype=np.float32).copy())
    for t, on, ch, p, v in ev:
        q = int(t / 1000 * sr)
        if q > pos: gen(q - pos); pos = q
        s.noteon(ch, p, v) if on else s.noteoff(ch, p)
    if N > pos: gen(N - pos)
    x = np.concatenate(out); x *= .9 / np.abs(x).max(); w = wave.open(f'{d}/{name}_gm.wav', 'wb'); w.setnchannels(2); w.setsampwidth(2); w.setframerate(sr); w.writeframes((x * 32767).astype('<i2').tobytes()); w.close()
    subprocess.run(f'ffmpeg -loglevel error -y -i {d}/{name}_gm.wav -b:a 128k {d}/{name}_gm.mp3 && ffmpeg -loglevel error -y -i {d}/{name}_gm.mp3 -ss 0 {d}/{name}_gm.wav', shell=True, check=True)
    print(name, round(len(x) / 2 / sr), 'с')
