/* Мера «фраза понята»: приказ + мерка из phrases.json → '' (понята) или причина. node tests/phrase-score.js — словарь правил один. */
'use strict';
const Talk = require('../talk.js'), DATA = require(process.env.FRESH === '2' ? './phrases3.json' : process.env.FRESH ? './phrases2.json' : './phrases.json').list; // FRESH=1 — вторые фразы, FRESH=2 — третьи: на них ничего не настраивалось
const CTX = (p) => ({ music: p.now === 'm', lists: ['Вечерний', 'Для танцев', 'Спокойные'], modes: Object.keys(Talk.SCENES).map((id) => ({ id, name: Talk.SCENES[id][0] })), sets: [], tracks: ['Track one', 'Дорога домой'], look: LOOK(p) });
const LOOK = (p) => ({ colors: Talk.roles(['оранжевый', 'фиолетовый', 'голубой']), scene: p.now === 'm' ? 'uni' : 'a-glow', bri: 70, speed: 40, music: p.now === 'm', name: '' });
const warmth = (l) => l.reduce((s, h) => s + parseInt(h.slice(1, 3), 16) - parseInt(h.slice(5, 7), 16), 0) / l.length;
function why(p, o) {
  const w = p.want; if (!o) o = { do: 'none' }; if (o.do !== w.do) return 'сделала «' + o.do + '», а надо «' + w.do + '»';
  if (w.name) return Talk.words(o.name || '').join(' ').includes(Talk.words(w.name).join(' ')) ? '' : 'имя «' + (o.name || '') + '»';
  if (w.do !== 'look') return '';
  const now = LOOK(p), r = Talk.apply(o, now), l = o.colors || (o.add || o.drop || o.shift ? r.colors.slice(1) : null), f = (l || []).map(Talk.family), t = [];
  const box = (x) => { const b = []; if (x.bri && (r.bri < x.bri[0] || r.bri > x.bri[1])) b.push('яркость ' + r.bri); if (x.speed && (r.speed < x.speed[0] || r.speed > x.speed[1])) b.push('скорость ' + r.speed); if (x.scene && !x.scene.includes(r.scene)) b.push('вид ' + r.scene); return b; };
  if ((w.need || w.ok || w.many || w.no) && !l) t.push('цвет не изменён');
  else { (w.need || []).forEach((n) => { if (![].concat(n).some((x) => f.includes(x))) t.push('нет ' + [].concat(n).join('/')); }); if (w.ok) { const bad = f.filter((x) => !w.ok.includes(x)); if (bad.length > (f.length > 2 ? 1 : 0)) t.push('лишние ' + bad.join(',')); } (w.no || []).forEach((x) => { if (f.includes(x)) t.push('лишний ' + x); }); if (w.many && new Set(f).size < w.many) t.push('мало разных цветов'); }
  if (w.warm && warmth(r.colors) <= warmth(now.colors) + 8) t.push('не теплее'); if (w.cold && warmth(r.colors) >= warmth(now.colors) - 8) t.push('не холоднее');
  if (w.any) { if (w.any.every((x) => box(x).length)) t.push(box(w.any[0]).join(', ')); } else t.push(...box(w));
  if (w.music != null && r.music !== w.music) t.push(w.music ? 'не под музыку' : 'осталась под музыку');
  return t.join('; ');
}
module.exports = { DATA, CTX, LOOK, why };
if (require.main === module) {
  let n = 0; const by = {}; DATA.forEach((p) => { const r = Talk.parse(p.t, CTX(p)), e = why(p, r.order); by[p.g] = by[p.g] || [0, 0]; by[p.g][1]++; if (!e) { n++; by[p.g][0]++; } if ((e && !process.argv.includes('-q')) || process.argv.includes('-v')) console.log((e ? '✗ ' : '✓ ') + p.t + ' → ' + Talk.tell(r.order) + (r.sure ? '' : ' [не уверена: ' + r.left.join(' ') + ']') + (e ? '   ⇒ ' + e : '')); });
  console.log('Словарь: понято ' + n + ' из ' + DATA.length + ' · ' + Object.keys(by).map((k) => k + ' ' + by[k].join('/')).join(' · '));
}
