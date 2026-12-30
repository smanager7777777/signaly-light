/*
 * talk.js — фраза → приказ свету: словарь правил и проверка ответа умной модели. Без DOM, сети и моделей.
 * Подключение: window.Talk / require('./talk.js').
 *
 * Приказ (order):
 *   {do: 'look', …}        новый вид; меняется только то, что названо:
 *       colors ['#RRGGBB'…] до пяти, scene (SCENES), music true/false (под музыку / без неё), bri 5–100, speed 0–100, melody 0–100,
 *       briBy, speedBy — насколько прибавить; shift 'warm'|'cool'|'soft'|'vivid'; add, drop — добавить / убрать цвет; mode, set — свой режим и набор по имени; name — подпись
 *   {do: 'on'|'off'|'next'|'prev'|'play'|'pause'|'undo'|'other'}, {do: 'save', name}, {do: 'list', name}, {do: 'track', name}, {do: 'none'}
 *
 * parse(текст, {music, lists, modes, sets, tracks}) → {order, sure, left} — sure: понято всё до слова, умную модель спрашивать незачем
 * other(приказ, прежние, {music}) → заметно иной приказ; norm(приказ) → проверенный или null (ответ умной модели разбирает talk-ai.js)
 */
(function (root) {
  'use strict';
  const clamp = (x, a, b) => Math.min(b, Math.max(a, x)), isHex = (c) => /^#[0-9a-f]{6}$/i.test(String(c || ''));
  // ---------- цвета: имя → [цвет для ленты, основы слов] ----------
  const COLORS = {
    'красный': ['#FF1414', 'красн рубинов'], 'алый': ['#FF3220', 'алый алая алое алого алым алые ало'], 'бордовый': ['#8C0A28', 'бордо винный винного винным вишнев'], 'малиновый': ['#E0144B', 'малинов'],
    'коралловый': ['#FF5A46', 'коралл'], 'оранжевый': ['#FF6A00', 'оранж апельсин рыж'], 'янтарный': ['#FF9A1E', 'янтар медов медны'], 'персиковый': ['#FFB478', 'персик бежев абрикос'], 'коричневый': ['#7A3A0A', 'коричн шоколадн ржавч ржавы'],
    'золотой': ['#FFB400', 'золот'], 'жёлтый': ['#FFD200', 'желт'], 'лимонный': ['#FFF03C', 'лимон'],
    'салатовый': ['#8CE61E', 'салат лайм'], 'зелёный': ['#14C83C', 'зелен'], 'тёмно-зелёный': ['#0A5A1E', ''], 'изумрудный': ['#00B46E', 'изумруд'], 'оливковый': ['#7A8C14', 'оливк болотн'], 'мятный': ['#7AF0B4', 'мятн'],
    'бирюзовый': ['#00D2BE', 'бирюз'], 'голубой': ['#3CB4FF', 'голуб'], 'лазурный': ['#0096FF', 'лазур'], 'синий': ['#1432FF', 'синий синяя синее синие синим сини синего синей синими синюю синева'], 'тёмно-синий': ['#0A1464', ''], 'индиго': ['#3C1EDC', 'индиго'],
    'фиолетовый': ['#7A1EFF', 'фиолет'], 'тёмно-фиолетовый': ['#2E0A5A', ''], 'сиреневый': ['#B482FF', 'сиренев'], 'лавандовый': ['#C8A0FF', 'лаванд'], 'пурпурный': ['#C81EDC', 'пурпур'],
    'розовый': ['#FF5AA0', 'розов'], 'нежно-розовый': ['#FFA0C0', ''], 'фуксия': ['#FF1E9C', 'фукси'],
    'белый': ['#FFFFFF', 'белый белая белое белые белым белого белой белыми белую беленьк'], 'тёплый белый': ['#FFD2A0', 'кремов ванильн'], 'холодный белый': ['#D2E6FF', 'серебр'], 'чёрный': ['#000000', 'черный черная черное черные черным черного черной черными черную'],
  };
  const MIXED = { темн: { 'красный': 'бордовый', 'зелёный': 'тёмно-зелёный', 'синий': 'тёмно-синий', 'голубой': 'синий', 'фиолетовый': 'тёмно-фиолетовый', 'оранжевый': 'коричневый', 'розовый': 'малиновый' }, ярк: { 'розовый': 'фуксия' }, тепл: { 'белый': 'тёплый белый' }, холодн: { 'белый': 'холодный белый' }, мягк: { 'белый': 'тёплый белый' } };
  const PALE = { 'красный': 'коралловый', 'зелёный': 'мятный', 'синий': 'голубой', 'голубой': 'холодный белый', 'фиолетовый': 'сиреневый', 'розовый': 'нежно-розовый', 'оранжевый': 'персиковый', 'жёлтый': 'тёплый белый', 'коричневый': 'персиковый' };
  ['светл', 'нежн', 'бледн', 'пастельн'].forEach((k) => { MIXED[k] = PALE; });
  const hexOf = (n) => (isHex(n) ? String(n).toUpperCase() : COLORS[n] ? COLORS[n][0] : null);

  // ---------- виды света: без музыки (ambient.js) и под музыку (presets.js) ----------
  const SCENES = {
    'a-glow': ['Перелив', 'перелив перетека градиент'], 'a-waves': ['Волны', 'волн'], 'a-breathe': ['Дыхание', 'дыш дыхан пульсир'], 'a-stars': ['Звёзды', 'мерца сверка искр искорк блест блеск блик звездочк огоньк'],
    'a-fire': ['Огонь', 'пламя пламен'], 'a-lines': ['Полосы', 'полос бежа бежи бегут бегущ бегал побеж пронос'], 'a-storm': ['Гроза', 'молни'], 'a-still': ['Ровный свет', 'ровн неподвижн статичн постоянн однотонн'],
    auto: ['Режиссёр', 'режиссер автоматич'], uni: ['Универсальный', 'универсальн'], club: ['Клубный', 'клуб'], melody: ['Мелодия', 'мелоди нот'], calm: ['Спокойный', ''], rock: ['Живые инструменты', 'инструмент гитар'], beat: ['Только ритм', 'ритм барабан бит удар'],
  };
  const isMusic = (id) => !!id && !!SCENES[id] && !/^a-/.test(id);

  // ---------- темы: слова | подпись | варианты «цвета / вид без музыки / яркость / скорость / вид под музыку» ----------
  const T = `
=yes =лес =лесу =леса =лесом лесн чащ тайг рощ|Лес|зелёный,изумрудный,салатовый,золотой/a-glow/65/25;тёмно-зелёный,зелёный,янтарный/a-waves/55/20;изумрудный,бирюзовый,лимонный/a-stars/60/30
джунгл тропич тропик|Джунгли|зелёный,салатовый,оранжевый,малиновый/a-waves/80/40;изумрудный,жёлтый,пурпурный/a-glow/75/35
болот|Болото|оливковый,тёмно-зелёный,салатовый/a-glow/45/20;тёмно-зелёный,мятный/a-breathe/40/15
=лето =летом летн =луг =лугу =поле полян =трава =траве =травы|Лето|салатовый,жёлтый,голубой,оранжевый/a-glow/90/30;зелёный,лимонный,лазурный/a-waves/85/35
весн цветущ сакур цветы цветок цветов цветами букет сад саду|Весна|розовый,нежно-розовый,салатовый,белый/a-glow/75/25;мятный,розовый,лимонный/a-stars/70/30;сиреневый,салатовый,нежно-розовый/a-waves/70/25
осен листопад|Осень|оранжевый,бордовый,золотой,коричневый/a-glow/65/25;янтарный,красный,оливковый/a-waves/60/25;коричневый,оранжевый,жёлтый/a-stars/60/30
зим снег снеж метел вьюг мороз =лед =льде =льда =льды ледян арктик север|Зима|голубой,холодный белый,лазурный/a-stars/65/25;белый,синий,бирюзовый/a-glow/70/20;холодный белый,сиреневый,голубой/a-waves/60/25
=море =моря =морем морск =морю океан прибо|Море|синий,бирюзовый,голубой/a-waves/65/30;тёмно-синий,лазурный,мятный/a-glow/55/20;бирюзовый,индиго,холодный белый/a-lines/65/30
пляж курорт|Пляж|лазурный,бирюзовый,золотой,персиковый/a-waves/90/30;голубой,жёлтый,коралловый/a-glow/85/25
подводн аквариум глубин|Под водой|тёмно-синий,бирюзовый,лазурный,изумрудный/a-glow/50/20;синий,мятный,фиолетовый/a-waves/50/25
=вода =воды =водой =воде =воду =река =реки =реке =рекой ручей ручь озер водопад|Вода|голубой,бирюзовый,синий/a-waves/60/22/melody;лазурный,холодный белый,тёмно-синий/a-lines/60/28/melody
дожд ливень|Дождь|голубой,синий,холодный белый/a-lines/50/40;тёмно-синий,бирюзовый,сиреневый/a-stars/45/35
гроз шторм бури буря|Гроза|тёмно-синий,фиолетовый,холодный белый/a-storm/75/50;индиго,белый,бирюзовый/a-storm/80/60
закат сумерк =садится|Закат|оранжевый,коралловый,розовый,фиолетовый/a-glow/60/20;красный,янтарный,пурпурный/a-waves/60/22;персиковый,малиновый,индиго/a-breathe/55/15
рассвет восход утро утрен утром|Рассвет|персиковый,розовый,золотой,голубой/a-glow/65/18;коралловый,лимонный,лазурный/a-waves/70/22
=вечер =вечера =вечером =вечеру вечерн|Вечер|янтарный,коралловый,сиреневый/a-glow/45/18;оранжевый,бордовый,тёплый белый/a-breathe/40/15
ноч|Ночь|тёмно-синий,индиго,сиреневый/a-stars/30/15;синий,тёмно-фиолетовый,голубой/a-glow/25/12
солн =день дневн полдень полдн|Солнце|жёлтый,тёплый белый,золотой/a-glow/95/20;лимонный,голубой,белый/a-glow/95/20
=небо =небе =неба облак|Небо|голубой,белый,лазурный/a-glow/80/18;лазурный,нежно-розовый,холодный белый/a-waves/75/20
звезд созвезд|Звёзды|белый,голубой,индиго/a-stars/55/20;холодный белый,сиреневый,тёмно-синий/a-stars/50/15
космос косми галакт вселенн планет|Космос|индиго,фиолетовый,бирюзовый,розовый/a-stars/55/25;тёмно-фиолетовый,фуксия,синий/a-glow/50/20;синий,белый,пурпурный/a-lines/60/35
=луна =луны =луной лунн|Луна|холодный белый,голубой,тёмно-синий/a-breathe/35/12;белый,индиго,сиреневый/a-glow/35/15
сияни аврор полярн|Северное сияние|изумрудный,бирюзовый,фиолетовый/a-waves/65/25;мятный,синий,пурпурный/a-glow/60/20
=огонь =огня огнен =огне костер костр камин|Огонь|оранжевый,красный,янтарный/a-fire/70/45;красный,золотой,бордовый/a-fire/75/55;янтарный,коралловый,коричневый/a-fire/55/35
свеч|Свечи|янтарный,оранжевый,тёплый белый/a-fire/35/28;золотой,персиковый/a-breathe/30/20
вулкан =лава =лавы =лавой =лаву =лаве магм =ад =аду адск|Лава|красный,оранжевый,бордовый/a-fire/85/50;алый,янтарный,коричневый/a-waves/80/40
пустын песок песч =песка =песке сафари египет|Пустыня|золотой,персиковый,оранжевый/a-glow/80/18;янтарный,коричневый,жёлтый/a-waves/75/22
=горы =горах =гор горн|Горы|голубой,белый,тёмно-синий/a-glow/70/18;лазурный,сиреневый,холодный белый/a-waves/65/20
радуг разноцвет цветн всеми|Радуга|красный,жёлтый,зелёный,голубой,фиолетовый/a-glow/85/40;фуксия,оранжевый,салатовый,лазурный,индиго/a-lines/90/55
неон неонов киберпанк =город =города =городе|Неон|фуксия,фиолетовый,бирюзовый/a-lines/85/60/club;лазурный,розовый,индиго/a-waves/80/50/club
ретро диско восьмидесят|Ретро|фуксия,оранжевый,бирюзовый,фиолетовый/a-lines/90/65/club;розовый,жёлтый,лазурный/a-waves/85/55/uni
вечеринк тусов танц танец дискотек праздн отрыв|Вечеринка|фуксия,жёлтый,бирюзовый,фиолетовый/a-lines/100/80/club;красный,лазурный,лимонный,пурпурный/a-waves/100/75/club;оранжевый,розовый,голубой/a-stars/100/80/uni
=рок =рока =роке концерт =метал|Рок-концерт|красный,белый,оранжевый/a-lines/100/75/rock;синий,белый,пурпурный/a-storm/100/80/rock
новогодн елк =елка рождеств гирлянд|Новый год|красный,зелёный,золотой,белый/a-stars/85/50;золотой,холодный белый,малиновый/a-stars/85/45;синий,белый,красный/a-lines/85/45
хэллоуин хеллоуин хелоуин хэлоуин тыкв ведьм|Хэллоуин|оранжевый,фиолетовый,салатовый/a-fire/60/45;бордовый,оранжевый,тёмно-фиолетовый/a-breathe/45/25
романти любов любви свидани влюбл|Романтика|розовый,малиновый,персиковый/a-breathe/40/12/calm;бордовый,коралловый,нежно-розовый/a-glow/38/14/calm;сиреневый,розовый,янтарный/a-waves/40/16/calm
ужас ужасы ужасов страшн жутк хоррор мрачн зловещ|Ужасы|бордовый,тёмно-фиолетовый,красный/a-breathe/25/18;тёмно-зелёный,салатовый,тёмно-синий/a-glow/25/15;красный,чёрный/a-storm/45/40
тревог тревож авари опасн паник сирена сирены|Тревога|красный,бордовый/a-breathe/85/80;красный,оранжевый/a-waves/90/85;алый,белый/a-lines/90/85
полиц мигалк|Мигалка|красный,синий/a-lines/100/90;синий,белый,красный/a-waves/100/90
волшеб магия магич маги сказк сказоч фея феи таинств загадоч мисти|Волшебство|фиолетовый,бирюзовый,розовый/a-stars/55/25;пурпурный,мятный,золотой/a-waves/55/25;индиго,лавандовый,фуксия/a-glow/50/20
=спать =сна =сну =сон =сном =снов уснуть засып засну поспать ночник баю|Ночник|янтарный,оранжевый/a-breathe/10/4;бордовый,коралловый/a-still/8/0;оранжевый/a-still/8/0
чита чтен почит книг книжк|Чтение|тёплый белый/a-still/85/0;белый,тёплый белый/a-still/90/0
работ сосредоточ поработ учеб =учить =уроки концентрац|Работа|холодный белый/a-still/100/0;белый/a-still/100/0
готовить готовк готовлю кухн уборк убираю убираться|Дела|белый/a-still/100/0;тёплый белый/a-still/100/0
фильм кино сериал телевизор мульт|Кино|тёмно-синий,индиго/a-still/14/0;тёмно-фиолетовый,бордовый/a-still/12/0
спокой споко расслаб отдых отдохн устал релакс медит умиротв тихое тихий тихо|Спокойствие|персиковый,янтарный,сиреневый/a-breathe/35/10/calm;голубой,мятный,лавандовый/a-glow/38/12/calm;бирюзовый,индиго/a-waves/35/14/calm
уют уютн домашн|Уют|янтарный,тёплый белый,оранжевый/a-glow/45/14/calm;персиковый,коралловый,золотой/a-fire/40/25/calm
груст печал тоск меланх плак|Грусть|синий,сиреневый,голубой/a-breathe/35/10/calm;тёмно-синий,лавандовый/a-glow/30/10/calm
радост весел весело счаст бодр взбодр позитив|Радость|жёлтый,оранжевый,салатовый,голубой/a-waves/95/65/uni;розовый,лимонный,бирюзовый/a-lines/95/65/uni
энерг драйв зажигат зажиг мощн|Энергия|оранжевый,фуксия,лимонный/a-lines/100/80/club;лазурный,белый,фиолетовый/a-waves/100/80/club
агресс злой злое злость ярост жестк|Ярость|красный,белый,оранжевый/a-storm/100/85/club;красный,чёрный,алый/a-lines/95/85/club
нежн мягк мягко пастельн ласков|Нежность|нежно-розовый,лавандовый,персиковый,мятный/a-glow/50/14/calm;персиковый,холодный белый,сиреневый/a-breathe/48/12/calm
роскош богат люкс шик|Роскошь|золотой,янтарный,тёплый белый/a-glow/70/20;бордовый,золотой/a-waves/65/20
кофе шоколад какао|Кофе|коричневый,янтарный,персиковый/a-glow/45/15
=игра =игры =игре играем поигр игров|Игра|фиолетовый,бирюзовый,фуксия/a-waves/75/50/uni
украин|Украина|синий,жёлтый/a-glow/85/20;голубой,золотой/a-waves/85/25`.trim().split('\n').map((l) => {
    const [w, name, v] = l.split('|');
    return { name, words: w.split(' '), vars: v.split(';').map((x) => { const [c, scene, bri, speed, m] = x.split('/'); return { colors: c.split(','), scene, bri: +bri, speed: +speed, m: m || '' }; }) };
  });

  // сочетания: вместе значат не то, что порознь
  const PHR = [[/северн[а-я]* сияни[а-я]*/, 'Северное сияние'], [/нов[а-я]{2,3} год[а-я]*/, 'Новый год'], [/(день|дня|дню) рождени[а-я]*/, 'Вечеринка'], [/ночн[а-я]* (город|клуб|улиц)[а-я]*/, 'Неон'], [/(под водой|морск[а-я]* (дно|дне|глубин)[а-я]*)/, 'Под водой'], [/звездн[а-я]* неб[а-я]*/, 'Звёзды'], [/(медленн[а-я]* )?танец вдвоем|медленн[а-я]* танец|вдвоем/, 'Романтика'], [/солнце садится/, 'Закат'], [/восход солнца|солнце вста[а-я]*/, 'Рассвет']];

  // ---------- слова ----------
  const words = (t) => String(t || '').toLowerCase().replace(/ё/g, 'е').replace(/(\d+)\s*%/g, '$1 процентов').replace(/[^a-zа-яіїєґ0-9]+/g, ' ').trim().split(' ').filter(Boolean);
  const fold = (s) => String(s).toLowerCase().replace(/ё/g, 'е');
  // расстояние правок до одной: оговорка распознавания в длинном слове не мешает
  function near(a, b) { if (Math.abs(a.length - b.length) > 1) return false; let i = 0, j = 0, d = 0; while (i < a.length && j < b.length) { if (a[i] === b[j]) { i++; j++; continue; } if (++d > 1) return false; if (a.length > b.length) i++; else if (a.length < b.length) j++; else { i++; j++; } } return d + (a.length - i) + (b.length - j) <= 1; }
  // основа слова: «=слово» — только целиком; до 4 букв — с окончанием до трёх; длиннее — любое окончание; «поагрессивнее» = «агрессивнее»
  const hit1 = (w, st) => (st[0] === '=' ? w === st.slice(1) : st.length < 3 ? w === st : w.startsWith(st) && (st.length > 4 || w.length - st.length <= 3));
  const hit = (w, st) => hit1(w, st) || (w.length > 6 && /^по.+(ее|ей|че|ше)$/.test(w) && hit1(w.slice(2), st));
  const any = (w, list) => list.some((s) => hit(w, s));
  const cw = Object.keys(COLORS).filter((k) => COLORS[k][1]).map((k) => [k, COLORS[k][1].split(' ')]), sw = Object.keys(SCENES).filter((k) => SCENES[k][1]).map((k) => [k, SCENES[k][1].split(' ')]);
  const STOP = new Set(('сделай сделать сделаем сделайте поставь ставь поставить включи включить включай вруби врубай устроим устрой давай дай хочу хочется хотелось захотелось бы мне нам меня нас пусть пускай будет было быть можно можешь пожалуйста плиз ну а и в во на с со по под к ко из за для до от о об как будто словно типа вроде такой такое такую такая этот это эту эта эти этой что чтобы чтоб нибудь то же ли свет света светом светит светить освещение лента ленту ленты лентой ленте подсветка подсветку подсветки цвет цвета цветом режим режима режиме вид стиль стиле атмосфера атмосферу настроение тон тона тонах весь все всю вся у тут здесь сейчас теперь эй слушай просто комната комнату комнате зал зале фон фоном фоне музыка музыку музыки музыкой песня песню песни трек немного чуть чутка слегка очень еще сначала потом затем вместе вперемешку будем смотреть посмотреть смотрим хорошо окей ок так я мы они он она оно когда где если или нужно надо пора поярче вариант какой какую какое какие нибуть либо год года фея сцена сцену яркость яркости скорость процентов процент процента половина половину тихо идет падает за окном окно').split(' '));
  const NUM = { ноль: 0, один: 1, два: 2, три: 3, четыре: 4, пять: 5, шесть: 6, семь: 7, восемь: 8, девять: 9, десять: 10, пятнадцать: 15, двадцать: 20, тридцать: 30, сорок: 40, пятьдесят: 50, шестьдесят: 60, семьдесят: 70, восемьдесят: 80, девяносто: 90, сто: 100, двадцати: 20, тридцати: 30, сорока: 40, пятидесяти: 50, шестидесяти: 60, семидесяти: 70, восьмидесяти: 80, девяноста: 90, ста: 100, десяти: 10, пяти: 5 };
  // самое похожее имя из списка (плейлист, режим, набор, трек): по словам, с окончаниями
  function match(list, name) {
    const q = words(name); let best = null, bs = 0; if (!q.length) return null;
    (list || []).forEach((n) => { const l = words(n); if (!l.length) return; let s = 0; q.forEach((w) => { if (l.some((x) => x === w)) s += 1; else if (l.some((x) => w.length > 3 && x.length > 3 && (x.slice(0, Math.max(4, Math.min(x.length, w.length) - 2)) === w.slice(0, Math.max(4, Math.min(x.length, w.length) - 2)) || near(x, w)))) s += 0.8; }); s = s / Math.max(q.length, l.length * 0.6); if (s > bs) { bs = s; best = n; } });
    return bs >= 0.6 ? best : null;
  }

  function parse(text, ctx) {
    ctx = ctx || {}; const w = words(text), used = new Array(w.length).fill(false), has = (l) => { const s = l.split(' '); let r = false; w.forEach((x, i) => { if (!used[i] && any(x, s)) { used[i] = true; r = true; } }); return r; }, seen = (l) => w.some((x) => any(x, l.split(' '))), line = w.join(' '), say = (re) => { const m = re.exec(line); if (!m) return null; const a = line.slice(0, m.index).split(' ').filter(Boolean).length, n = m[0].trim().split(' ').length; for (let i = a; i < a + n; i++) used[i] = true; return m; };
    const done = (o, sure) => { const left = w.filter((x, i) => !used[i] && !STOP.has(x)); return { order: norm(o) || { do: 'none' }, sure: sure == null ? !left.length : sure, left }; }, orig = String(text || '').trim().replace(/[.!?…\s]+$/, '');
    if (!w.length) return done({ do: 'none' }, true);
    const tail = (re) => { const m = re.exec(orig); return m ? m[1].trim().replace(/^[«"“„]+|[»"”]+$/g, '') : ''; };
    // ---------- сохранить, отменить, другой вариант ----------
    if (/^(сохрани|запомни|запиши)/.test(line)) { const n = tail(/(?:под названием|под именем|с названием|с именем|назови(?: его| её| ее)?|назвав|как)\s+(.+)$/i); return done({ do: 'save', name: n }, true); }
    if (/^(отмен|верни (все )?(как|назад|обратно)|верни$|как было|сделай как было|назад$|убери это|нет верни)/.test(line)) return done({ do: 'undo' }, true);
    if (/(друго[йе] (вариант|свет|режим|вид)|друг(ой|ое|ая|ие)$|еще (один )?(вариант|раз)|не нравится|не то$|по другому|по-другому|иначе|что нибудь другое|вариант еще|поменяй$|следующий вариант|новый вариант|попробуй еще)/.test(line) && !seen('песн трек музык')) return done({ do: 'other' }, true);
    // ---------- музыка: треки и плейлисты ----------
    let m = say(/(?:плейлист|список|подборк)[а-я]* ?/);
    if (m) { const n = match(ctx.lists, line.slice(m.index + m[0].length)); if (n) return done({ do: 'list', name: n }, true); const rest = tail(/(?:плейлист|список|подборк)[а-яё]*\s+(.+)$/i); return done(rest ? { do: 'list', name: rest } : { do: 'none' }, true); }
    if (/(следующ|дальше|переключи( |$)|перелистни|пропусти|друг(ую|ой|ая) (песн|трек|музык))/.test(line) && !seen('цвет вид режим вариант')) return done({ do: 'next' }, true);
    if (/(предыдущ|прошл(ый|ую|ая) (трек|песн)|верни (песн|трек|ту песн)|(трек|песню) назад)/.test(line)) return done({ do: 'prev' }, true);
    if ((/(^| )(на )?пауз/.test(line) && !/сними|сня|убер|с пауз/.test(line)) || /^(стоп$|останови|замри)|(выключи|выруби|останови|убери|заглуши) (эту )?(музык|песн|трек|звук)/.test(line)) return done({ do: 'pause' }, true);
    if (/^(играй|продолж|поехали$|включи (музык|песн|трек|звук)[а-я]*$|запусти (музык|песн|трек)[а-я]*$|включай (музык|песн)[а-я]*$|сними с паузы)/.test(line)) return done({ do: 'play' }, true);
    m = /(?:включи|поставь|запусти|найди) (?:песн|трек|композици|мелоди)[а-я]* (.+)$/.exec(line); if (m) { const n = match(ctx.tracks, m[1]); if (n) return done({ do: 'track', name: n }, true); }

    // ---------- приметы вида ----------
    const o = { do: 'look' }, off = /^(все )?(выключ|погас|гаси|туши|потуш|отключ|выруб|вырубай|погаси)/.test(line) || /(свет|ленту|все) (выключи|погаси)/.test(line);
    const calmDown = say(/(убери|без|не надо|хватит|меньше|отключи|выключи|не нужны?) (эт[а-я]+ )?(миган|вспыш|строб|мельтеш|мерцан|морган|молни)[а-я]*/) || say(/(не (мига|морга|мельтеш|мерца)[а-я]*)/) || say(/(хватит|перестань|прекрати|пусть не) (мига|морга|мельтеш|мерца)[а-я]*/);
    if (calmDown) { o.speed = 12; o.scene = ctx.music ? 'calm' : 'a-glow'; }
    if (say(/(под|с|в такт|в ритм|в ритме|по|вместе с) (эту |эта |этой |нашу |нашей )?(музык|песн|трек|мелоди|бит)[а-я]*/) || say(/в такт|в ритм[а-я]*/)) o.music = true;
    if (say(/без (музык|песн|звук)[а-я]*/) || say(/не (под|реагиру[а-я]+ на) музык[а-я]*/)) o.music = false;
    // свои режимы и наборы — по имени
    m = say(/(?:режим|вид|сцен)[а-я]* /); if (m) { const rest = line.slice(m.index + m[0].length), n = match((ctx.modes || []).map((x) => x.name), rest); if (n) { const x = ctx.modes.find((y) => y.name === n); used.fill(true); if (SCENES[x.id]) o.scene = x.id; else o.mode = x.id; o.name = n; return done(o, true); } used.fill(false); }
    m = say(/набор[а-я]* (цвет[а-я]* )?/); if (m) { const n = match((ctx.sets || []).map((x) => x.name), line.slice(m.index + m[0].length)); if (n) { used.fill(true); o.set = ctx.sets.find((x) => x.name === n).id; o.name = n; return done(o, true); } }
    // яркость
    const small = seen('чуть немного слегка капельку чутка'), big = seen('сильно намного гораздо заметно'), step = small ? 12 : big ? 45 : 25;
    let pc = null; for (let i = 0; i < w.length; i++) { let v = /^\d{1,3}$/.test(w[i]) ? +w[i] : NUM[w[i]]; if (v == null) continue; let j = i; if (v >= 20 && v < 100 && NUM[w[i + 1]] > 0 && NUM[w[i + 1]] < 10) { v += NUM[w[i + 1]]; j++; } if (v < 0 || v > 100) continue; if (/^процент/.test(w[j + 1] || '') || seen('яркост ярче темнее скорост')) { pc = v; for (let q = i; q <= j; q++) used[q] = true; if (/^процент/.test(w[j + 1] || '')) used[j + 1] = true; break; } }
    const spd = seen('скорост быстр медлен');
    const glare = say(/(слишком|очень|больно) ярк[а-я]*|не так ярк[а-я]*|не ярк[а-я]*/), eyes = say(/глаза? (режет|слепит|болят|устали)[а-я]*|режет глаза?|слепит( глаза)?/);
    if (glare || eyes) o.briBy = -(big ? 45 : 25);
    else if (say(/(вполовину|в половину|наполовину|вдвое|в два раза) (темн|туск|тиш)[а-я]*/) || say(/(темн|туск)[а-я]* (вполовину|наполовину|вдвое|в два раза)/)) o.briBy = -50;
    else if (say(/(на |в )?(половину|полов[а-я]+) (яркост[а-я]*|света|мощности)/) || say(/яркост[а-я]* (на |в )?половин[а-я]*/) || say(/^(в |на )?(пол силы|полсилы|вполсилы)$/) || say(/в ?полсилы/)) o.bri = 50;
    else if (say(/(на |в )?(максимум|максимальн[а-я]+|полную|всю катушку)( яркост[а-я]*| мощност[а-я]*)?/) || say(/ярк[а-я]* (на |в )?(максимум|полную)/)) { if (spd) o.speed = 100; else o.bri = 100; }
    else if (say(/(на |в )?(минимум|минимальн[а-я]+)( яркост[а-я]*)?/) || say(/еле еле|чуть чуть света|еле (видно|заметно|горит)|едва (видно|заметно|горит)[а-я]*/)) o.bri = 8;
    else if (pc != null) { const dn = seen('темнее меньше убав уменьш'), up = seen('ярче добав прибав больше увелич') && !/(до|на) /.test(' ' + line); if (spd) o.speed = pc; else if (dn && /на /.test(line)) o.briBy = -pc; else if (up || (/на /.test(line) && seen('ярче прибав добав'))) o.briBy = pc; else o.bri = pc; has('темнее меньше убав уменьш ярче добав прибав больше увелич яркост скорост'); }
    else if (has('ярче поярче светлее посветлее') || say(/(добавь|прибавь|больше|побольше) (яркост|свет)[а-я]*/) || say(/^прибавь$/) || say(/(темно|темновато|ничего не видно|плохо видно)$/)) o.briBy = step;
    else if (has('темнее потемнее темней тусклее потусклее тусклей приглуши приглушен приглушить убавь') || say(/(меньше|поменьше|убавь|потише|тише) (яркост|свет)[а-я]*/) || say(/(свет|ленту) (потише|тише)/) || say(/^(потише|тише)$/)) o.briBy = -step;
    { const at = (re) => w.findIndex((x, i) => !used[i] && re.test(x) && !(w[i + 1] && cw.some(([, l]) => any(w[i + 1], l)))), hit = (i) => { used[i] = true; if (/^(свет|освещени)/.test(w[i + 1] || '')) used[i + 1] = true; }; if (o.bri == null && o.briBy == null) { const a = at(/^(ярко|яркий|яркое|яркая|яркие)$/), b = at(/^(тускло|тусклый|тусклое|тусклая|неярко|неяркий|неяркое)$/); if (a >= 0) { o.bri = 90; hit(a); } else if (b >= 0) { o.bri = 30; hit(b); } } }
    if (o.bri == null && o.briBy == null && has('темнота темноте темноту темноты полумрак полутьм =тьма =тьме мрак потемки')) o.bri = 25;
    if (seen('приглушенн') && o.briBy) { delete o.briBy; o.bri = 35; }
    // темы из нескольких слов — раньше отдельных слов
    const th = []; PHR.forEach(([re, n]) => { const m2 = re.exec(line), i = m2 ? line.slice(0, m2.index).split(' ').filter(Boolean).length : 0; if (m2 && !used[i]) { say(re); const t = T.find((x) => x.name === n); if (!th.includes(t)) th.push(t); } });
    // скорость
    if (o.speed == null) { if (has('быстрее побыстрее быстрей живее поживее энергичнее динамичнее резче')) o.speedBy = step; else if (has('медленнее помедленнее медленней плавнее поплавнее спокойнее поспокойнее')) o.speedBy = -step; else if (has('медленно медленн плавно плавн неспешн неторопл')) o.speed = 18; else if (has('быстро быстр динамичн')) o.speed = 82; }
    if (say(/тише|потише/)) { if (o.speedBy == null && o.briBy == null) o.briBy = -step; }
    // оттенок целиком
    const hasColor = w.some((x) => cw.some(([, l]) => any(x, l)));
    if (has('теплее потеплее теплей')) o.shift = 'warm'; else if (has('холоднее похолоднее холодней')) o.shift = 'cool'; else if (has('насыщеннее поярче-цвет сочнее')) o.shift = 'vivid'; else if (has('нежнее понежнее бледнее побледнее мягче помягче пастельнее')) o.shift = 'soft';
    // цвета
    const cols = [], addTo = say(/^(добавь|добавить|подмешай|еще добавь|и добавь)/), dropIt = say(/^(убери|без|убрать|не надо)/);
    for (let i = 0; i < w.length; i++) {
      const f = used[i] ? null : cw.find(([, l]) => any(w[i], l)); if (!f) continue; let n = f[0]; used[i] = true;
      for (let q = i - 1; q >= Math.max(0, i - 2); q--) { const k = Object.keys(MIXED).find((x) => w[q].startsWith(x)); if (k) { used[q] = true; n = MIXED[k][n] || n; break; } if (!STOP.has(w[q])) break; }
      if (!cols.includes(n)) cols.push(n);
    }
    if (!cols.length && !o.shift) { if (say(/тепл[а-я]* (свет|тон|цвет|оттен)[а-я]*/) || say(/(свет|тон|цвет|оттен)[а-я]* (по)?тепл[а-я]*/) || say(/в теплых( тонах| цветах)?/)) cols.push(...(/тон|цвета|оттен/.test(line) ? ['оранжевый', 'янтарный', 'коралловый'] : ['тёплый белый'])); else if (say(/холодн[а-я]* (свет|тон|цвет|оттен)[а-я]*/) || say(/(свет|тон|цвет|оттен)[а-я]* холодн[а-я]*/)) cols.push(...(/тон|цвета|оттен/.test(line) ? ['голубой', 'синий', 'бирюзовый'] : ['холодный белый'])); else if (say(/(обычн|нормальн|просто бел|дневн)[а-я]* (свет|освещен)[а-я]*/)) { cols.push('белый'); o.scene = 'a-still'; if (o.bri == null) o.bri = 100; } }
    if (cols.length) { if (addTo) o.add = cols.map(hexOf); else if (dropIt) o.drop = cols.map(hexOf); else o.colors = cols.map(hexOf); }
    // темы
    // у каждого слова — самая длинная подходящая основа; после «не» — не считается
    w.forEach((x, i) => { if (used[i]) return; let b = null, bl = 0; T.forEach((t) => t.words.forEach((q) => { if (hit(x, q)) { const l = q.replace('=', '').length + (q[0] === '=' ? 0.5 : 0); if (l > bl) { bl = l; b = t; } } })); if (!b && x.length >= 7) b = T.find((t) => t.words.some((q) => q.length >= 6 && near(x.slice(0, q.length), q))) || null; if (!b) return; used[i] = true; if (w[i - 1] === 'не') { used[i - 1] = true; return; } if (!th.includes(b)) th.push(b); });
    // виды света
    let sc = null; if (!o.scene) { const f = []; for (const [k, l] of sw) w.forEach((x, i) => { if (!used[i] && any(x, l)) { used[i] = true; if (!f.includes(k)) f.push(k); } }); const mu = f.filter(isMusic), am = f.filter((k) => !isMusic(k)); sc = mu.length > 1 ? 'uni' : mu[0] || (am.includes('a-storm') ? 'a-storm' : am.includes('a-fire') ? 'a-fire' : am[0]) || null; if (sc === 'a-lines' && ctx.music && o.music !== false) { sc = null; o.music = true; o.melody = 70; } }
    if (say(/не двига[а-я]*|просто гор[а-я]*|одним цветом/)) sc = 'a-still'; if (/только (ритм|барабан)/.test(line)) { sc = 'beat'; say(/только (ритм|барабан)[а-я]*/); }
    if (sc) o.scene = sc;
    if (sc && isMusic(sc) && o.music == null) o.music = true;
    const said = ['colors', 'bri', 'speed', 'scene'].filter((k) => o[k] != null); // названо в самой фразе, а не взято из темы
    if (th.length && !calmDown) { const a = th.slice().sort((x, y) => (y.vars[0].m ? 1 : 0) - (x.vars[0].m ? 1 : 0)), t = th[0], v = blend(th); if (!o.colors) o.colors = v.colors; if (!o.scene) o.scene = (ctx.music || o.music) && o.music !== false ? (a[0].vars[0].m || null) : v.scene; if (o.bri == null && o.briBy == null) o.bri = v.bri; if (o.speed == null && o.speedBy == null) o.speed = v.speed; o.name = th.map((x) => x.name).slice(0, 2).join(' + '); o.theme = th.length === 1 ? t.name : ''; o.variant = 0; o.said = said; }
    const only = Object.keys(o).length === 1;
    if (off && (only || /^(все )?(выключ|погас|гаси|туши|потуш|отключ|выруб)[а-я]*( (все|свет|ленту|лампу|его|подсветку|лампы))*$/.test(line))) { has('выключ погас гаси туши потуш отключ выруб'); return done({ do: 'off' }, !w.some((x, i) => !used[i] && !STOP.has(x))); }
    if (only && /^(включ|зажг|зажиг|вруб|запусти|да будет)[а-я]*( (все|свет|ленту|лампу|его|подсветку|лампы|обратно|снова))*$/.test(line)) { has('включ зажг зажиг вруб запусти обратно снова'); return done({ do: 'on' }, true); }
    if (only) return done({ do: 'none' }, false);
    const r = done(o); if (th.length > 1 || /(^| )(не|но|только|кроме|чтобы|если|когда|пока) /.test(line.replace(/^(чтобы|хочу чтобы) /, '')) && !calmDown && !o.briBy && sc !== 'beat') r.sure = false; if (addTo && !cols.length) r.sure = false;
    return r;
  }
  // две темы сразу («лес на рассвете»): цвета обеих, вид — от первой, остальное — среднее
  function blend(l) { const v = l.slice(0, 2).map((t) => t.vars[0]); if (v.length < 2) return { colors: v[0].colors.map(hexOf), scene: v[0].scene, bri: v[0].bri, speed: v[0].speed }; return { colors: [...new Set([v[0].colors[0], v[1].colors[0], v[0].colors[1], v[1].colors[1] || v[1].colors[0], v[0].colors[2] || v[0].colors[0]])].map(hexOf), scene: v[0].scene, bri: Math.round((v[0].bri + v[1].bri) / 2), speed: Math.round((v[0].speed + v[1].speed) / 2) }; }

  // ---------- проверка приказа ----------
  const DO = ['look', 'on', 'off', 'next', 'prev', 'play', 'pause', 'undo', 'other', 'save', 'list', 'track', 'none'];
  function norm(o) {
    if (!o || !DO.includes(o.do)) return null; const r = { do: o.do }, n = (k, a, b) => { if (o[k] != null && o[k] !== '' && isFinite(o[k])) r[k] = clamp(Math.round(+o[k]), a, b); }, str = (k, l) => { if (typeof o[k] === 'string' && o[k].trim()) r[k] = o[k].trim().replace(/[\u0000-\u001f<>]/g, '').slice(0, l || 40); }, cl = (k, l) => { const c = (Array.isArray(o[k]) ? o[k] : []).map(hexOf).filter(Boolean).filter((x, i, a) => a.indexOf(x) === i).slice(0, l); if (c.length) r[k] = c; };
    if (['save', 'list', 'track'].includes(o.do)) { str('name'); return r; }
    if (o.do !== 'look') return r;
    cl('colors', 5); cl('add', 3); cl('drop', 3); if (SCENES[o.scene]) r.scene = o.scene; if (typeof o.music === 'boolean') r.music = o.music;
    n('bri', 5, 100); n('speed', 0, 100); n('melody', 0, 100); n('briBy', -90, 90); n('speedBy', -90, 90); if (['warm', 'cool', 'soft', 'vivid'].includes(o.shift)) r.shift = o.shift; str('name'); str('mode', 60); str('set', 60); str('theme'); n('variant', 0, 99); if (Array.isArray(o.said)) r.said = o.said.filter((k) => ['colors', 'bri', 'speed', 'scene'].includes(k));
    if (r.scene && r.music === false && isMusic(r.scene)) delete r.scene; if (r.scene && r.music === true && !isMusic(r.scene)) delete r.scene; // вид не из той половины — выберет программа
    return Object.keys(r).some((k) => !['do', 'name', 'theme', 'variant', 'said'].includes(k)) ? r : null;
  }
  // ---------- цвета ----------
  const rgb = (h) => [1, 3, 5].map((i) => parseInt(h.slice(i, i + 2), 16)), hx = (a) => '#' + a.map((v) => clamp(Math.round(v), 0, 255).toString(16).padStart(2, '0')).join('').toUpperCase(), mix = (a, b, k) => { const x = rgb(a), y = rgb(b); return hx(x.map((v, i) => v + (y[i] - v) * k)); };
  function hsv(h) { const [r, g, b] = rgb(h).map((v) => v / 255), M = Math.max(r, g, b), m = Math.min(r, g, b), d = M - m; let H = 0; if (d) H = M === r ? ((g - b) / d) % 6 : M === g ? (b - r) / d + 2 : (r - g) / d + 4; return [((H * 60) + 360) % 360, M ? d / M : 0, M]; }
  // семья цвета: для «убери красный» и проверок
  function family(h) { const [H, s, v] = hsv(h); if (v < 0.12) return 'black'; if (s < 0.24) return 'white'; if (s < 0.45 && H > 15 && H < 50) return 'white'; if (v < 0.6 && H >= 12 && H < 45) return 'brown'; if (H < 14 || H >= 345) return s < 0.6 ? 'pink' : 'red'; if (H < 45) return 'orange'; if (H < 68) return 'yellow'; if (H < 160) return 'green'; if (H < 190) return 'cyan'; if (H < 252) return 'blue'; if (H < 292) return 'purple'; return 'pink'; }
  const lum = (h) => { const [r, g, b] = rgb(h); return (0.3 * r + 0.59 * g + 0.11 * b) / 255; };
  // 1–5 названных цветов → пять ролей набора: фон, главный, второй, акцент, самый яркий
  function roles(l) {
    let c = l.map(hexOf).filter(Boolean); if (!c.length) return null; const dark = c.find((h) => hsv(h)[2] < 0.12); let lit = c.filter((h) => h !== dark); if (!lit.length) lit = ['#FFFFFF'];
    const deep = lit.length > 2 ? lit.find((h) => hsv(h)[2] < 0.45) : null, use = deep ? lit.filter((h) => h !== deep) : lit, a = use[0], b = use[1] || a, d = use[2] || use[1] || a;
    return [dark || (deep ? mix(deep, '#000000', 0.35) : mix(a, '#000000', 0.86)), a, b, d, use[3] || mix(d, '#FFFFFF', 0.55)];
  }
  function shift(l, k) { return l.map((h, i) => { const s = hsv(h)[1]; if (k === 'warm') return mix(h, '#FF7A14', i ? 0.34 : 0.2); if (k === 'cool') return mix(h, '#2878FF', i ? 0.34 : 0.2); if (k === 'soft') return i ? mix(h, '#FFE8E0', 0.42) : h; if (k === 'vivid') { const a = rgb(h), m = Math.min(...a), M = Math.max(...a) || 1; return s < 0.12 ? h : hx(a.map((v) => (v - m * 0.7) * 255 / Math.max(1, M - m * 0.7) * Math.min(1, M / 255 + 0.15))); } return h; }); }
  // приказ + нынешний вид {colors (пять ролей), scene, bri, speed, music} → полный вид для показа
  function apply(o, now) {
    const r = Object.assign({}, now); if (o.colors) r.colors = roles(o.colors); let c = (r.colors || []).slice();
    if (o.add && c.length) { c[3] = o.add[0]; c[4] = o.add[1] || mix(o.add[0], '#FFFFFF', 0.45); r.colors = c; }
    if (o.drop && c.length) { const fs = o.drop.map(family), keep = c.slice(1).filter((h) => !fs.includes(family(h)) && family(h) !== 'white'); const u = keep.length ? keep : ['#FFFFFF']; r.colors = roles(u.length < 3 && keep.length ? u.concat(keep.map((h) => mix(h, '#FFFFFF', 0.3))).slice(0, 3) : u); }
    if (o.shift && r.colors) r.colors = shift(r.colors, o.shift);
    if (o.bri != null) r.bri = o.bri; if (o.briBy) r.bri = clamp(Math.round(o.briBy === -50 ? r.bri / 2 : r.bri + (Math.abs(o.briBy) >= 45 ? o.briBy : Math.sign(o.briBy) * Math.max(Math.abs(o.briBy), 0))), 5, 100);
    if (o.speed != null) r.speed = o.speed; if (o.speedBy) r.speed = clamp(r.speed + o.speedBy, 0, 100); if (o.melody != null) r.melody = o.melody;
    if (o.music != null) r.music = o.music; if (o.scene) { r.scene = o.scene; r.music = isMusic(o.scene); } if (o.name) r.name = o.name; return r;
  }
  // насколько два вида разные, 0…1: вид света, цвета, яркость и скорость
  function differs(a, b) { if (!a || !b) return 1; const ca = (a.colors || []).map(hexOf).filter(Boolean), cb = (b.colors || []).map(hexOf).filter(Boolean); let d = 0; if (ca.length && cb.length) { const f = (x, y) => x.reduce((s, h) => s + Math.min(...y.map((q) => { const p = rgb(h), z = rgb(q); return Math.hypot(p[0] - z[0], p[1] - z[1], p[2] - z[2]) / 441; })), 0) / x.length; d = Math.max(f(ca, cb), f(cb, ca)); } return clamp((a.scene !== b.scene ? 0.45 : 0) + d * 1.6 + Math.abs((a.bri || 70) - (b.bri || 70)) / 250 + Math.abs((a.speed || 40) - (b.speed || 40)) / 300, 0, 1); }
  // «Другой вариант» по правилам: следующий вариант темы, дальше — другой вид и перестановка цветов
  const RING = { a: ['a-glow', 'a-waves', 'a-lines', 'a-stars', 'a-breathe', 'a-fire'], m: ['uni', 'club', 'melody', 'rock', 'calm'] };
  function other(o, prev, ctx) {
    ctx = ctx || {}; if (!o || o.do !== 'look') return null; const old = (prev || []).concat([o]), k = (o.variant || 0) + 1, mus = o.music === false ? false : !!(ctx.music || o.music), t = o.theme && T.find((x) => x.name === o.theme), out = []; let n = Object.assign({}, o, { variant: k }); ['briBy', 'speedBy', 'shift', 'add', 'drop'].forEach((x) => delete n[x]);
    if (t) t.vars.forEach((v, i) => out.push(Object.assign({}, n, { colors: v.colors.map(hexOf), scene: mus ? v.m || RING.m[(i + k) % 5] : v.scene, bri: v.bri, speed: v.speed })));
    const base = (o.colors || (ctx.look && ctx.look.colors && ctx.look.colors.slice(1, 4)) || ['#FF6A00', '#7A1EFF']).slice(), ring = mus ? RING.m : RING.a, st = ring.indexOf(o.scene);
    for (let i = 1; i <= ring.length; i++) { const c = base.slice(i % base.length).concat(base.slice(0, i % base.length)); out.push(Object.assign({}, n, { colors: c, scene: ring[(st + i + ring.length) % ring.length], speed: clamp((o.speed == null ? 40 : o.speed) + (i % 2 ? 15 : -10), 0, 100) })); }
    out.forEach((x) => { x.q = Math.min(...old.map((y) => differs(x, y))); }); const good = out.find((x) => x.q >= 0.4) || out.sort((a, b) => b.q - a.q)[0]; delete good.q; return norm(good);
  }
  // словами: что сделано
  const nameOf = (h) => { h = hexOf(h); const e = Object.keys(COLORS).find((k) => COLORS[k][0] === h); if (e) return e; let b = '', bd = 1e9; Object.keys(COLORS).forEach((k) => { const p = rgb(h), q = rgb(COLORS[k][0]), d = Math.hypot(p[0] - q[0], p[1] - q[1], p[2] - q[2]); if (d < bd) { bd = d; b = k; } }); return b; };
  function tell(o) {
    if (!o) return 'Не поняла'; const a = { on: 'Включаю свет', off: 'Гашу свет', next: 'Следующий трек', prev: 'Предыдущий трек', play: 'Играем', pause: 'Пауза', undo: 'Вернула, как было', other: 'Другой вариант', none: 'Не поняла — свет не трогаю' }; if (a[o.do]) return a[o.do];
    if (o.do === 'save') return 'Сохраняю режим' + (o.name ? ' «' + o.name + '»' : ''); if (o.do === 'list') return 'Плейлист «' + (o.name || '') + '»'; if (o.do === 'track') return 'Трек «' + (o.name || '') + '»';
    const p = [], by = (v, up, dn) => (v > 0 ? up : dn), sh = { warm: 'теплее', cool: 'холоднее', soft: 'нежнее', vivid: 'насыщеннее' };
    if (o.colors) p.push(o.colors.map(nameOf).filter((x, i, l) => l.indexOf(x) === i).join(', ')); if (o.add) p.push('добавляю ' + o.add.map(nameOf).join(', ')); if (o.drop) p.push('убираю ' + o.drop.map(nameOf).join(', ')); if (o.shift) p.push(sh[o.shift]); if (o.scene) p.push('вид «' + SCENES[o.scene][0] + '»'); else if (o.music != null) p.push(o.music ? 'под музыку' : 'без музыки');
    if (o.bri != null) p.push('яркость ' + o.bri + ' %'); if (o.briBy) p.push(by(o.briBy, 'ярче', 'темнее')); if (o.speed != null) p.push(o.speed < 30 ? 'медленно' : o.speed > 65 ? 'быстро' : 'не спеша'); if (o.speedBy) p.push(by(o.speedBy, 'быстрее', 'медленнее'));
    const s = p.join(' · '); return (o.name ? o.name + (s ? ': ' : '') : '') + (o.name ? s : s.charAt(0).toUpperCase() + s.slice(1));
  }
  // то же — вслух: коротко, название темы или режима вперёд цифр; одиночное слово — с разбегом («Делаю ярче»): так и живее, и понятнее после превращения голоса
  function speak(o) {
    const up = (s) => s.charAt(0).toUpperCase() + s.slice(1), and = (l) => (l.length > 1 ? l.slice(0, -1).join(', ') + ' и ' + l[l.length - 1] : l[0]), uniq = (l) => l.map(nameOf).filter((x, i, q) => q.indexOf(x) === i); if (!o || o.do !== 'look') return tell(o) + '.'; if (o.mode && o.name) return 'Режим «' + o.name + '».'; if (o.name || o.pic) return 'Включаю: ' + String(o.name || o.pic).replace(/ \+ /g, ' и ').toLowerCase() + '.';
    const p = [], c = o.colors ? uniq(o.colors) : []; if (c.length) p.push((c.length > 1 ? 'цвета: ' : 'цвет — ') + and(c)); if (o.add) p.push('добавляю ' + and(uniq(o.add))); if (o.drop) p.push('убираю ' + and(uniq(o.drop))); if (o.shift) p.push({ warm: 'теплее', cool: 'холоднее', soft: 'нежнее', vivid: 'насыщеннее' }[o.shift]); if (o.scene) p.push('режим «' + SCENES[o.scene][0] + '»'); else if (o.music != null) p.push(o.music ? 'под музыку' : 'без музыки');
    if (o.bri != null) p.push('яркость ' + o.bri + ' %'); if (o.briBy) p.push(o.briBy > 0 ? 'ярче' : 'темнее'); if (o.speed != null) p.push(o.speed < 30 ? 'медленно' : o.speed > 65 ? 'быстро' : 'не спеша'); if (o.speedBy) p.push(o.speedBy > 0 ? 'быстрее' : 'медленнее'); const s = p.join(', '); return up(/^(ярче|темнее|быстрее|медленнее|теплее|холоднее|нежнее|насыщеннее|медленно|быстро|не спеша)/.test(s) ? 'делаю ' + s : s || 'готово') + '.';
  }
  // частые ответы — их голос готовит заранее (windows/say.js); names — свои режимы
  const phrases = (names) => { const l = ['on', 'off', 'next', 'prev', 'play', 'pause', 'undo', 'other', 'none'].map((d) => speak({ do: d })), look = (x) => l.push(speak(Object.assign({ do: 'look' }, x))); [1, -1].forEach((v) => { look({ briBy: v }); look({ speedBy: v }); }); ['warm', 'cool', 'soft', 'vivid'].forEach((v) => look({ shift: v })); Object.keys(SCENES).forEach((k) => look({ scene: k })); (names || []).forEach((n) => l.push('Режим «' + n + '».')); T.forEach((t) => look({ name: t.name })); Object.keys(COLORS).forEach((k) => look({ colors: [COLORS[k][0]] })); for (let b = 10; b <= 100; b += 10) look({ bri: b }); return l.filter((x, i) => l.indexOf(x) === i); };
  const Talk = { COLORS, SCENES, THEMES: T, DO, parse, norm, other, apply, roles, shift, family, differs, tell, speak, phrases, nameOf, hexOf, isMusic, match, words };
  if (typeof module !== 'undefined' && module.exports) module.exports = Talk;
  else root.Talk = Talk;
})(typeof globalThis !== 'undefined' ? globalThis : this);
