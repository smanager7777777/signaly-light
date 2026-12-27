# Разметка RWC → один файл: доли, такты, части, удары, бас, голос. python3 tests/real-truth.py <rwc-annotations> <rwc-annotations-archive> <куда.json>
import bisect, csv, glob, json, os, sys, mido
A, B, out = sys.argv[1:4]; P = A + '/01_annotations_preprocessed/'; res = {}
voc = {}
for r in csv.DictReader(open(P + 'MIDI_aligned/metadata_mapping_vocals.csv', encoding='utf8'), delimiter=';'): voc.setdefault(r['RWCID'], []).append((r['MIDITrackName'], int(r['SemitoneOffset'] or 0)))
for r in csv.DictReader(open(A + '/metadata.csv', encoding='utf8'), delimiter=';'):
    i = r['RWCID']; c = i[4]; o = {'genre': r['GenreSub'], 'main': r['GenreMain']}
    f = P + f'beats/RWC-{c}/{i}.csv'
    if c not in 'PG' or not os.path.exists(f): continue
    b = [l.strip().split(';') for l in open(f)][1:]; o['beats'] = [round(float(x[0]) * 1000) for x in b]; o['down'] = [round(float(x[0]) * 1000) for x in b if x[1] == '1']
    g = glob.glob(B + f'/AIST_RWC-MDB-{c}-2001_CHORUS/RM-{i[4:]}.CHORUS.TXT')
    if g: o['parts'] = [[int(x[0]) * 10, int(x[1]) * 10, x[2].strip('"')] for x in (l.strip().split('\t') for l in open(g[0], encoding='latin1')) if len(x) > 2 and x[0].isdigit()]
    m = mido.MidiFile(P + f'MIDI_aligned/RWC-{c}/{i}.mid')
    # время тиков — по карте темпов
    ev = []
    for tr in m.tracks:
        k = 0
        for x in tr: k += x.time; ev.append((k, tr.name, x))
    tempo = sorted((k, x.tempo) for k, _, x in ev if x.type == 'set_tempo'); mp = []; s = 0; k0 = 0; u = 500000
    for k, v in tempo: s += (k - k0) * u / m.ticks_per_beat / 1000; mp.append((k, s, v)); k0, u = k, v
    ks = [x[0] for x in mp]
    def ms(k):
        q = bisect.bisect_right(ks, k) - 1
        return k * 500000 / m.ticks_per_beat / 1000 if q < 0 else mp[q][1] + (k - mp[q][0]) * mp[q][2] / m.ticks_per_beat / 1000
    pr = {}; d = {'kick': [], 'snare': [], 'hat': [], 'cym': []}; bass = []; mel = []; names = dict(voc.get(i, []))
    for k, n, x in ev:
        if x.type == 'program_change': pr[(n, x.channel)] = x.program
        if x.type != 'note_on' or not x.velocity: continue
        q = round(ms(k)); p = x.note
        if x.channel == 9 and 'PER' not in n.upper():
            z = 'kick' if p in (35, 36) else 'snare' if p in (38, 40, 37, 39) else 'hat' if p in (42, 44, 46, 51, 53, 59) else 'cym' if p in (49, 52, 55, 57) else None
            if z: d[z].append(q)
        elif 32 <= pr.get((n, x.channel), 0) <= 39: bass.append([q, p])
        if n in names: mel.append([q, p + names[n]])
    o['drums'] = {a: sorted(set(v)) for a, v in d.items()}; o['bass'] = sorted(bass); o['voc'] = sorted(mel); res[i] = o
json.dump(res, open(out, 'w')); print(len(res), 'записей')
