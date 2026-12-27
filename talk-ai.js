/*
 * talk-ai.js — свободная фраза → приказ свету через языковую модель (llama.cpp, llama-server): подсказка, схема ответа, проверка. Без DOM.
 * Подключение: после talk.js; window.TalkAi / require('./talk-ai.js').
 *
 * body(фраза, {music, look, lists}, {prev}) → тело запроса /v1/chat/completions; read(ответ, ctx) → приказ (Talk.fromModel) или null.
 * Подсказка одинакова для всех фраз — модель считает её один раз и держит в памяти, на фразу уходит только её длина.
 */
(function (root) {
  'use strict';
  const Talk = root.Talk || (typeof require === 'function' ? require('./talk.js') : null);
  const S = (id) => Talk.SCENES[id][0], NAMES = Object.keys(Talk.COLORS), AMB = Object.keys(Talk.SCENES).filter((k) => !Talk.isMusic(k)), MUS = ['uni', 'club', 'melody', 'calm', 'rock', 'beat'];
  const SYSTEM = `Ты управляешь цветным светом в комнате: на стене светодиодная лента. Хозяйка говорит обычной фразой, ты отвечаешь одним JSON — что сделать.

do:
«свет» — новый вид света или любая его перемена: цвет, картинка, настроение, занятие, ярче, темнее, быстрее, теплее;
«включить», «выключить» — сам свет;
«играть», «пауза», «дальше», «назад» — музыка: запустить, остановить, следующая и предыдущая песня;
«плейлист» — включить список песен, name — его название;
«отменить» — вернуть, как было; «другой» — ей не нравится, нужен другой вариант;
«сохранить» — запомнить нынешний свет, name — как назвать;
«непонятно» — фраза не про свет, не про музыку и не про настроение.

Для «свет» представь то, о чём она говорит, и передай это светом:
name — что это, 1–3 слова;
colors — от 1 до 5 цветов из списка, первый — главный. Назвала цвета сама — бери ровно их. Картина должна узнаваться: у леса — зелёные, у огня — оранжевый и красный, у моря — синие и бирюзовые, у снега — белый и голубой;
scene — как свет движется;
bri — яркость: 5–12 ночник и сон, 10–30 кино, страшное, темнота, 35–50 тихий вечер, романтика, отдых, 60–75 обычно, 85–100 работа, чтение, уборка, праздник, танцы;
speed — скорость: 0 неподвижно, 10–25 спокойно, 40 обычно, 70–100 быстро, бодро, тревожно.
Просит только чуть изменить — повтори нынешний свет и поменяй одно: «ярче» — bri больше на 20, «темнее» — меньше на 20.

scene без музыки: «Перелив» — цвета медленно перетекают; «Волны» — широкие волны; «Дыхание» — вся лента плавно светлеет и темнеет; «Звёзды» — тёмный фон, мерцают точки: небо, снег, гирлянда; «Огонь» — живое пламя; «Полосы» — полосы бегут по ленте; «Гроза» — тучи и вспышки молний; «Ровный свет» — не движется: чтение, работа, дела.
scene под музыку: «Универсальный» — барабаны, бас и мелодия; «Клубный» — ритм и вспышки, для танцев; «Мелодия» — ноты бегут по ленте, плавно; «Спокойный» — медленные волны без вспышек; «Живые инструменты» — рок, гитара, голос; «Только ритм» — одни барабаны.
Музыка играет — бери scene под музыку, если она не просит «без музыки». Музыка не играет — scene без музыки.`;
  const now = (c) => { const l = (c && c.look) || {}, col = (l.colors || []).slice(1, 4).map(Talk.nameOf).filter((x, i, a) => a.indexOf(x) === i); return 'Сейчас: ' + (col.join(', ') || 'белый') + '; «' + (l.scene && Talk.SCENES[l.scene] ? S(l.scene) : 'Перелив') + '»; яркость ' + (l.bri == null ? 70 : l.bri) + ', скорость ' + (l.speed == null ? 40 : l.speed) + '; музыка ' + (c && c.music ? 'играет' : 'не играет') + '.'; };
  const EX = [
    [{ look: { colors: Talk.roles(['оранжевый', 'фиолетовый', 'голубой']), scene: 'a-glow', bri: 70, speed: 40 } }, 'Хочу как на болоте ночью', { do: 'свет', name: 'Ночное болото', colors: ['тёмно-зелёный', 'оливковый', 'салатовый'], scene: 'Звёзды', bri: 30, speed: 15 }],
    [{ look: { colors: Talk.roles(['зелёный', 'жёлтый']), scene: 'a-waves', bri: 50, speed: 30 } }, 'Пусть станет немного светлее', { do: 'свет', name: 'Немного светлее', colors: ['зелёный', 'жёлтый'], scene: 'Волны', bri: 68, speed: 30 }],
    [{ look: { colors: Talk.roles(['синий', 'белый']), scene: 'uni', bri: 80, speed: 50 }, music: true }, 'Давай что-нибудь африканское, жаркое', { do: 'свет', name: 'Африка', colors: ['оранжевый', 'красный', 'жёлтый', 'зелёный'], scene: 'Только ритм', bri: 95, speed: 75 }],
    [{ look: { colors: Talk.roles(['красный']), scene: 'club', bri: 90, speed: 70 }, music: true }, 'Листай песню вперёд', { do: 'дальше' }],
    [{ look: { colors: Talk.roles(['голубой', 'белый']), scene: 'a-glow', bri: 60, speed: 20 } }, 'Жду подругу на чай', { do: 'свет', name: 'Чаепитие', colors: ['тёплый белый', 'янтарный', 'персиковый'], scene: 'Перелив', bri: 60, speed: 12 }],
    [{ look: { colors: Talk.roles(['розовый']), scene: 'a-breathe', bri: 40, speed: 20 } }, 'Сколько стоит билет до Львова', { do: 'непонятно' }],
  ];
  const ask = (t, c, prev) => now(c) + '\nФраза: ' + t + (prev && prev.length ? '\nУже было, не понравилось: ' + prev.map((p) => (p.colors || []).map(Talk.nameOf).join(', ') + (p.scene ? ' — «' + S(p.scene) + '»' : '')).join('; ') + '. Предложи заметно другое: другие цвета и другой scene, но о том же.' : '');
  const SCHEMA = { anyOf: [
    { type: 'object', properties: { do: { const: 'свет' }, name: { type: 'string', maxLength: 28 }, colors: { type: 'array', items: { enum: NAMES }, minItems: 1, maxItems: 5 }, scene: { enum: AMB.concat(MUS).map(S) }, bri: { type: 'integer', minimum: 5, maximum: 100 }, speed: { type: 'integer', minimum: 0, maximum: 100 } }, required: ['do', 'name', 'colors', 'scene', 'bri', 'speed'], additionalProperties: false },
    { type: 'object', properties: { do: { enum: ['включить', 'выключить', 'играть', 'пауза', 'дальше', 'назад', 'отменить', 'другой', 'непонятно'] } }, required: ['do'], additionalProperties: false },
    { type: 'object', properties: { do: { enum: ['плейлист', 'сохранить'] }, name: { type: 'string', maxLength: 40 } }, required: ['do', 'name'], additionalProperties: false },
  ] };
  const TalkAi = {
    SYSTEM, SCHEMA,
    messages(t, c, prev) { const m = [{ role: 'system', content: SYSTEM + '\n\nЦвета: ' + NAMES.join(', ') + '.' }]; EX.forEach(([x, q, a]) => m.push({ role: 'user', content: ask(q, x) }, { role: 'assistant', content: JSON.stringify(a) })); m.push({ role: 'user', content: ask(String(t).slice(0, 300), c, prev) }); return m; },
    body(t, c, o) { o = o || {}; return { messages: TalkAi.messages(t, c, o.prev), temperature: o.prev && o.prev.length ? 0.9 : 0.2, top_p: 0.9, max_tokens: 200, cache_prompt: true, chat_template_kwargs: { enable_thinking: false }, response_format: { type: 'json_schema', json_schema: { name: 'light', strict: true, schema: SCHEMA } } }; },
    read(r, c) { let x = null; try { const t = r.choices[0].message.content, a = t.indexOf('{'), b = t.lastIndexOf('}'); x = JSON.parse(t.slice(a, b + 1)); } catch (e) { return null; } return Talk.fromModel(x, c); },
  };
  if (typeof module !== 'undefined' && module.exports) module.exports = TalkAi;
  else root.TalkAi = TalkAi;
})(typeof globalThis !== 'undefined' ? globalThis : this);
