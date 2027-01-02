// From collected numbers to the report. Pure: no network, no clock.
import { activatedD1, AGENT_START, PROFILE_START, total, wilson } from '../lib/collect.mjs';
import { add, addMonths, monthEnd, monthStart } from '../lib/dates.mjs';
import { label, weekday } from './words.ru.mjs';

const N = v => v == null ? 'нет данных' : Math.round(v).toLocaleString('ru-RU');
const P = (v, d = 0) => v == null ? '—' : `${(v * 100).toFixed(d).replace('.', ',')}%`;
const X = (v, d = 1) => v == null || !Number.isFinite(v) ? '—' : v.toFixed(d).replace('.', ',');
const rate = (a, b) => b ? a / b : null;
const frac = (a, b) => b ? `${P(a / b)} (${N(a)} из ${N(b)})` : 'нет базы';
const ci = (k, n) => { const c = wilson(k, n); return c ? `${P(c[0])}–${P(c[1])}` : '—'; };
const signed = (v, t) => (v > 0 ? '+' : v < 0 ? '−' : '') + t(Math.abs(v));
const dm = d => `${d.slice(8)}.${d.slice(5, 7)}`;
const OSN = { Macintosh: 'macOS', Windows: 'Windows', Linux: 'Linux', iOS: 'iOS', Android: 'Android' };
const MON = ['янв', 'фев', 'мар', 'апр', 'май', 'июн', 'июл', 'авг', 'сен', 'окт', 'ноя', 'дек'];
const month = m => `${MON[+m.slice(5, 7) - 1]} ${m.slice(2, 4)}`;
const cell = (rows, k) => rows?.find(r => r.d[0] === k)?.m ?? [0, 0];

export function build(o, { releases = [], notes = null, calendar = [], toolVersion = '' } = {}) {
  const Y = o.reportDate, B = [], back = k => add(Y, -k), { d, d_prev: dp, w, w_prev: wp, m, m_prev: mp } = o.windows, c = o.cohorts;
  const h = t => B.push({ h: t }), h3 = t => B.push({ h3: t }), p = t => B.push({ p: t }), note = t => B.push({ p: t, note: true }), list = l => l.length && B.push({ list: l }), table = (head, rows) => B.push({ table: { head, rows } });
  const e = (win, n) => win.ev[n] ?? { users: 0, events: 0 };
  const EXT = (os, cn) => cn !== o.homeCountry, isOs = x => os => os === x;
  const mature = back(1);
  const d1 = { day: total(c, 'work1', mature, mature, Y), w: total(c, 'work1', back(7), mature, Y), wp: total(c, 'work1', back(14), back(8), Y), m: total(c, 'work1', back(28), mature, Y), mp: total(c, 'work1', back(56), back(29), Y), all: total(c, 'work1', PROFILE_START, mature, Y) };
  const d1ext = total(c, 'work1', back(28), mature, Y, EXT), open1 = total(c, 'open1', back(28), mature, Y), act = total(c, 'work0', back(28), mature, Y), actp = total(c, 'work0', back(56), back(29), Y), aD1 = activatedD1(c, back(28), mature, Y);
  const inst = (a, b, s) => total(c, null, a, b, Y, s).den;
  const ins = { d: inst(Y, Y), dp: inst(back(7), back(7)), w: inst(back(6), Y), wp: inst(back(13), back(7)), m: inst(back(27), Y), mp: inst(back(55), back(28)) };
  const S = o.state.now, Sp = o.state.prev;
  const unstable = wn => rate(o.stability[wn].all.users, o.windows[wn].app);

  // ---- comparisons: one list feeds the table, the summary and the metrics -----------------------
  const cnt = (name, a, b, good = 1) => ({ name, a, b, kind: 'n', good }), evs = (name, a, b) => ({ name, a, b, kind: 'n', events: true }), shr = (name, a, an, b, bn, good = 1) => ({ name, a: rate(a, an), b: rate(b, bn), a1: a, an, b1: b, bn, kind: 'p', good });
  const pairs = (x, y, kx, ky) => [
    cnt('Посетители главной сайта', x.home, y.home), cnt('Нажали «скачать»', x.download, y.download), shr('Главная → клик на скачивание', x.homeDownload, x.home, y.homeDownload, y.home),
    cnt('Новые установки', ins[kx], ins[ky]), cnt('Работали в dev3', x.work, y.work), cnt('Работали в других странах', x.workExt, y.workExt), evs('Задач создано', e(x, 'task_created').events, e(y, 'task_created').events),
    evs('Запусков агентов', e(x, 'agent_launched').events, e(y, 'agent_launched').events), shr('Открывали и столкнулись с ошибкой', e(x, 'app_exception').users, x.app, e(y, 'app_exception').users, y.app, -1),
    cnt('Восстанавливали сессию', e(x, 'session_recovered').users, e(y, 'session_recovered').users, -1)];
  const D1row = (x, y) => shr('D1 работы', x.num, x.den, y.num, y.den);
  const verdict = r => {
    if (r.events) return 'без вывода';
    if (r.kind === 'n') { if (Math.max(r.a, r.b) < 10) return 'мало данных'; return Math.abs(r.a - r.b) > 1.96 * Math.sqrt(r.a + r.b) ? (Math.sign(r.a - r.b) === r.good ? 'лучше' : 'хуже') : 'в пределах шума'; }
    if (Math.min(r.an ?? 0, r.bn ?? 0) < 30) return 'мало данных';
    const q = (r.a1 + r.b1) / (r.an + r.bn), se = Math.sqrt(q * (1 - q) * (1 / r.an + 1 / r.bn)), z = se ? (r.a - r.b) / se : 0;
    return Math.abs(z) > 1.96 ? (Math.sign(z) === r.good ? 'лучше' : 'хуже') : 'в пределах шума';
  };
  const compare = rows => rows.map(r => r.kind === 'n' ? [r.name, N(r.a), N(r.b), signed(r.a - r.b, N), r.b ? signed(r.a / r.b - 1, v => P(v)) : '—', verdict(r)]
    : [r.name, frac(r.a1, r.an), frac(r.b1, r.bn), r.a == null || r.b == null ? '—' : signed((r.a - r.b) * 100, v => X(v)) + ' п.п.', '—', verdict(r)]);
  const weekRows = [D1row(d1.w, d1.wp), ...pairs(w, wp, 'w', 'wp')], monthRows = [D1row(d1.m, d1.mp), shr('Поработали в день установки', act.num, act.den, actp.num, actp.den), ...pairs(m, mp, 'm', 'mp')];
  const recent = releases.filter(r => /^v\d+\.\d+\.\d+$/.test(r.tag) && r.published.slice(0, 10) >= back(13) && r.published.slice(0, 10) <= Y).map(r => ({ tag: r.tag, day: r.published.slice(0, 10) })).sort((a, b) => a.day < b.day ? -1 : 1);

  // ---- summary ---------------------------------------------------------------------------------
  const A = o.agents.w.rel, bobr = A?.by.Bobr ?? { users: 0, events: 0 }, Ad = o.agents.d.rel;
  const winI = inst(back(27), Y, isOs('Windows')), winA = total(c, 'work0', back(28), mature, Y, isOs('Windows')), winD1 = total(c, 'work1', back(28), mature, Y, isOs('Windows'));
  const winErr = [cell(o.stability.m.hit, 'Windows')[0], cell(o.stability.m.base, 'Windows')[0]], macErr = [cell(o.stability.m.hit, 'Macintosh')[0], cell(o.stability.m.base, 'Macintosh')[0]];
  const changes = [...weekRows.map(r => [r, '7 дней']), ...monthRows.map(r => [r, '28 дней'])].map(([r, t]) => ({ r, t, v: verdict(r) }));
  const say = ({ r, t }) => `${r.name}, ${t}: ${r.kind === 'n' ? `${N(r.b)} → ${N(r.a)}` : `${P(r.b)} → ${P(r.a)}`}`;
  const better = changes.filter(x => x.v === 'лучше').map(say), worse = changes.filter(x => x.v === 'хуже').map(say);
  // True once a published build reports through the host: several caveats below then end by themselves.
  const shipped = (o.newStream ?? []).some(r => r.d[1] === 'stable' && r.d[0] === 'agent_launched');
  const weekend = [5, 6].includes(new Date(Y + 'T00:00:00Z').getUTCDay());
  const summary = [
    `D1 работы: вернулись на следующий день ${frac(d1.m.num, d1.m.den)} новых установок за 28 дней, интервал ${ci(d1.m.num, d1.m.den)}. За предыдущие 28 дней было ${frac(d1.mp.num, d1.mp.den)}.`,
    `Вчерашняя проверка D1: установили ${dm(mature)} (${weekday(mature)}), работали ${dm(Y)} (${weekday(Y)}): ${d1.day.num} из ${d1.day.den}. Предварительно.`,
    `Воронка за 28 дней: главная ${N(m.home)} → клик на скачивание ${N(m.homeDownload)} (${P(rate(m.homeDownload, m.home), 1)}); новые установки ${N(ins.m)}, связи с посетителями сайта нет.`,
    `Активная база: ${N(d.work)} за день, ${N(w.work)} за 7 дней, ${N(m.work)} за 28 дней; в других странах ${N(w.workExt)} за 7 дней.${weekend ? ' Отчётный день пришёлся на выходной.' : ''}`,
    `Bobr: ${N(bobr.users)} из ${N(A?.all.users)} запускавших агентов с ${dm(A?.start ?? Y)} (запусков ${N(bobr.events)}).${shipped ? ' В старых версиях чаты Bobr не считаются.' : ' Занижено: выпущенные версии не считают чаты Bobr.'}`,
    `Windows за 28 дней: ${N(winI)} новых установок, работали ${N(m.workOs.Windows ?? 0)}, ошибки у ${frac(...winErr)} против ${P(rate(...macErr))} на macOS.`,
    `Стало заметно лучше: ${better.length ? better.join('; ') : 'ничего за пределами шума'}.`, `Стало заметно хуже: ${worse.length ? worse.join('; ') : 'ничего за пределами шума'}.`];

  // Days when the world, not the product, moves the numbers. One in either 28-day window spoils the comparison.
  const special = calendar.filter(x => x.from <= Y && (x.to ?? Y) >= back(55)).map(x => `${x.to === x.from ? dm(x.from) : `${dm(x.from)}–${x.to ? dm(x.to) : 'сейчас'}`}: ${x.text}`);
  if (special.length) summary.push(`Особые дни в окнах сравнения: ${special.join('; ')}. Изменения вокруг них не читать как реакцию на продукт.`);

  h('Кратко');
  B.push({ tiles: [{ label: 'D1 работы, 28 дней', value: P(d1.m.rate), sub: `${d1.m.num} из ${d1.m.den}, 95%: ${ci(d1.m.num, d1.m.den)}` }, { label: 'Работали за 7 дней', value: N(w.work), sub: `неделей раньше ${N(wp.work)}` }, { label: 'Новые установки, 28 дней', value: N(ins.m), sub: `раньше ${N(ins.mp)}` }, { label: 'Главная → скачать', value: P(rate(m.homeDownload, m.home), 1), sub: `${m.homeDownload} из ${m.home}` }] });
  list(summary);
  note(`Данные за ${dm(Y)} предварительные: GA дополняет их до трёх суток.`);
  if (notes?.facts?.length) { h3('Что проверено вручную'); list(notes.facts); }
  if (notes?.hypotheses?.length) { h3('Гипотезы, не факты'); list(notes.hypotheses); }
  if (notes?.recommendations?.length) { h3('Рекомендации по ожидаемому эффекту'); list(notes.recommendations.slice(0, 3)); }

  // ---- D1 --------------------------------------------------------------------------------------
  h('1. Возвращаются ли новички работать на следующий день');
  p('**Вход в когорту:** первый день установки, когда окно выпущенной версии впервые сообщило возраст «день 0» и не делало этого в прошлые 30 дней. **Работа:** создал задачу или запустил агента. **D1:** работа в следующий календарный день. Открытие и фоновый сигнал работой не считаются.');
  const condRow = (name, cond, from, to) => { const t = total(c, cond, from, to, Y); return [name, ...(t.den ? [`${t.num} из ${t.den}`, P(t.rate), ci(t.num, t.den)] : ['нет созревших когорт', '—', '—'])]; };
  table(['За 28 дней когорт', 'Люди', 'Доля', '95% интервал'], [condRow('Поработали в день установки', 'work0', back(28), mature), condRow('Открыли приложение на следующий день', 'open1', back(28), mature), condRow('D1: работали на следующий день', 'work1', back(28), mature),
    ['D1 среди поработавших в день установки', `${aD1.num} из ${aD1.den}`, P(aD1.rate), ci(aD1.num, aD1.den)], ['D1 в других странах', `${d1ext.num} из ${d1ext.den}`, P(d1ext.rate), ci(d1ext.num, d1ext.den)]]);
  table(['Все когорты с ' + dm(PROFILE_START), 'Люди', 'Доля', '95% интервал'], [condRow('D1', 'work1', PROFILE_START, Y), condRow('Хотя бы раз за дни 1–7', 'work1_7', PROFILE_START, Y), condRow('Ровно на 7-й день (D7)', 'work7', PROFILE_START, Y), condRow('D14', 'work14', PROFILE_START, Y), condRow('D30', 'work30', PROFILE_START, Y), condRow('Хотя бы раз за дни 1–30', 'work1_30', PROFILE_START, Y)]);
  const ms = []; for (let x = monthStart(PROFILE_START); x <= Y; x = addMonths(x, 1)) ms.push(x);
  const mrow = ms.map(x => { const a = x < PROFILE_START ? PROFILE_START : x, b = monthEnd(x), T = k => total(c, k, a, b, Y); return { x, size: inst(a, b), w0: T('work0'), w1: T('work1'), w7: T('work1_7'), a1: activatedD1(c, a, b, Y) }; });
  B.push({ chart: { type: 'bar', title: 'Новички по месяцу установки: доля, %', unit: '%', labels: mrow.map(r => `${month(r.x)} (${r.size})`), series: [['Поработали сразу', 'w0'], ['D1', 'w1'], ['Вернулись за дни 1–7', 'w7']].map(([name, k]) => ({ name, values: mrow.map(r => r[k].den ? r[k].rate * 100 : null) })), note: 'В скобках размер когорты. Август начинается 28-го, последний месяц неполный.' } });
  table(['Месяц установки', 'Новые', 'Работали сразу', 'D1', 'Дни 1–7', 'D1 среди начавших сразу'], mrow.map(r => [month(r.x), N(r.size), frac(r.w0.num, r.w0.den), frac(r.w1.num, r.w1.den), frac(r.w7.num, r.w7.den), frac(r.a1.num, r.a1.den)]));
  const wk = []; for (let k = 12; k >= 0; k--) { const b = back(1 + k * 7), a = add(b, -6); if (a >= PROFILE_START) wk.push({ a, t: total(c, 'work1', a, b, Y) }); }
  B.push({ chart: { title: 'D1 по неделям установки, %', unit: '%', labels: wk.map(x => dm(x.a)), series: [{ name: 'D1', values: wk.map(x => x.t.den >= 5 ? x.t.rate * 100 : null) }], note: 'Недели, где меньше 5 новых установок, пропущены. Когорты маленькие, поэтому скачки ожидаемы.' } });
  table(['Установили', 'День', 'Новые', 'Работали сразу', 'D1'], c.slice(-9, -1).map(x => { const a = total([x], 'work0', x.date, x.date, Y), b = total([x], 'work1', x.date, x.date, Y); return [dm(x.date), weekday(x.date), N(b.den), N(a.num), `${b.num} из ${b.den}`]; }));

  // ---- funnel ----------------------------------------------------------------------------------
  h('2. Воронка: где теряем людей');
  note('Посетителя сайта и установку GA не связывает. До установки и после неё это две разные воронки; отношение между ними только оценка.');
  const fw = Object.entries({ 'Вчера': ['d', d], '7 дней': ['w', w], '28 дней': ['m', m], 'Прошлые 28': ['mp', mp] });
  table(['Шаг', ...fw.map(([n]) => n)], [
    ['Открыли главную', ...fw.map(([, [, x]]) => N(x.home))], ['Тот же человек нажал «скачать»', ...fw.map(([, [, x]]) => `${N(x.homeDownload)} (${P(rate(x.homeDownload, x.home), 1)})`)],
    ['Скопировал команду установки', ...fw.map(([, [, x]]) => `${N(x.homeCopy)} (${P(rate(x.homeCopy, x.home), 1)})`)], ['Страница /thanks/ после установки', ...fw.map(([, [k]]) => cell(o.site.events, 'install_thanks_view')[0] ? (k === 'm' ? N(cell(o.site.events, 'install_thanks_view')[0]) : '—') : 'событий нет')],
    ['Новые установки (день 0)', ...fw.map(([, [k]]) => N(ins[k]))], ['Отношение установок к кликам, оценка', ...fw.map(([, [k, x]]) => x.download ? X(ins[k] / x.download) : '—')],
    ['Работали в день установки', ...[[Y, Y], [back(6), Y], [back(27), Y], [back(55), back(28)]].map(([a, b]) => { const t = total(c, 'work0', a, b, Y); return frac(t.num, t.den); })]]);
  B.push({ chart: { type: 'bar', title: 'Сайт по месяцам', labels: Object.keys(o.months).map(month), series: [{ name: 'Посетители главной', values: Object.values(o.months).map(x => x.home) }, { name: 'Нажали «скачать»', values: Object.values(o.months).map(x => x.download) }] } });
  const st = o.site, sp = o.sitePrev;
  h3('Источники, 28 дней');
  table(['Источник', 'Посетители', 'Было', 'Нажали «скачать»'], st.sources[0].map(r => [label(r.d[0]), N(r.m[0]), N(cell(sp.sources[0], r.d[0])[0]), N(cell(st.sources[1], r.d[0])[0])]));
  note('Человек с двумя источниками попадает в обе строки. Direct включает переходы, где источник потерян: мессенджеры, приложения, часть ссылок из ИИ.');
  h3('Страны и системы посетителей, 28 дней');
  table(['Страна', 'Посетители', 'Нажали «скачать»'], st.countries[0].slice(0, 8).map(r => [r.d[0], N(r.m[0]), N(cell(st.countries[1], r.d[0])[0])]));
  table(['Система посетителя', 'Посетители', 'Тот же нажал «скачать»', 'Было'], st.os[0].map(r => { const k = r.d[0], f = z => { const v = cell(z.os[0], k)[0]; return [v + cell(z.os[1], k)[0] - cell(z.os[2], k)[0], v]; }; return [OSN[k] ?? k, N(r.m[0]), frac(...f(st)), frac(...f(sp))]; }));
  const phones = ['iOS', 'Android'].reduce((a, k) => a + cell(st.os[0], k)[0], 0);
  p(`С телефонов пришло примерно ${P(rate(phones, m.home))} посетителей: установить dev3 оттуда нельзя.`);
  const ev28 = Object.fromEntries(st.events.map(r => [r.d[0], r.m])), evp = Object.fromEntries(sp.events.map(r => [r.d[0], r.m]));
  h3('Что делают на сайте, 28 дней');
  table(['Действие', 'Люди', 'Доля посетителей', 'Людей раньше'], [['scroll_depth', 'Прокрутка'], ['promo_video_play', 'Включили ролик'], ['clip_view', 'Посмотрели короткий клип'], ['carousel_navigate', 'Листали карусель'], ['github_repo_click', 'Ушли на GitHub'], ['nav_anchor_click', 'Переход по меню'], ['element_click', 'Другие клики'], ['install_command_copy', 'Скопировали команду'], ['download_click', 'Нажали «скачать»']].map(([k, n]) => [n, N(ev28[k]?.[0] ?? 0), P(rate(ev28[k]?.[0] ?? 0, m.home)), N(evp[k]?.[0] ?? 0)]));
  const secs = (st.sections ?? []).filter(r => !/not set/.test(r.d[0]) && /^[\w-]{1,40}$/.test(r.d[0]));
  if (secs.length) note(`Секции с параметром (мало данных, параметр заведён 31.12): ${secs.slice(0, 8).map(r => `${r.d[0]} ${r.m[0]}`).join(', ')}.`);
  const plat = (st.platform ?? []).filter(r => !/not set/.test(r.d[0]) && /^\w{1,40}$/.test(r.d[0]));
  note(`Выбранная платформа скачивания известна для ${N(plat.reduce((a, r) => a + r.m[0], 0))} из ${N(m.download)}: ${plat.map(r => `${r.d[0]} ${r.m[0]}`).join(', ') || 'пока пусто'}. install_os в GA не заведён.`);

  // ---- activity --------------------------------------------------------------------------------
  h('3. Активная база');
  note('Один запрос уникальных на объединение «создал задачу ИЛИ запустил агента» в каждом окне, а не сумма по дням.');
  const PD = o.spread.now, PDp = o.spread.prev;
  table(['Показатель', 'Сейчас', 'Период раньше'], [['За день', N(d.work), `${N(dp.work)} (${weekday(Y)} неделю назад)`], ['За 7 дней', N(w.work), N(wp.work)], ['За 28 дней', N(m.work), N(mp.work)], ['День / 28 дней', P(rate(d.work, m.work)), P(rate(dp.work, mp.work))], ['7 дней / 28 дней', P(rate(w.work, m.work)), P(rate(wp.work, mp.work))],
    ['Рабочих дней на человека за неделю', X(rate(PD.personDays, PD.users)), X(rate(PDp.personDays, PDp.users))], ['Работали 4+ дня из 7', PD.by ? frac(PD.by.slice(4).reduce((a, v) => a + v, 0), PD.users) : 'не сошлось', PDp.by ? frac(PDp.by.slice(4).reduce((a, v) => a + v, 0), PDp.users) : 'не сошлось'],
    ['Задач на автора за 7 дней', X(rate(e(w, 'task_created').events, e(w, 'task_created').users)), X(rate(e(wp, 'task_created').events, e(wp, 'task_created').users))], ['Запусков на пользователя за 7 дней', X(rate(e(w, 'agent_launched').events, e(w, 'agent_launched').users)), X(rate(e(wp, 'agent_launched').events, e(wp, 'agent_launched').users))],
    ['Подтверждённый человеком день (Human WAB)', o.humanWab == null ? 'недоступно' : N(o.humanWab), 'недоступно']]);
  note(o.humanWab == null ? `Подтверждённых человеком дней пока нет: их ещё не прислала ни одна выпущенная версия${o.wanted.person_work === null ? ', и параметр не заведён в GA' : ''}. Это отсутствие данных, не ноль. В релизах до v1.70.0 оба события шлёт интерфейс после действия человека, поэтому общая база там почти вся человеческая.` : 'Посчитано по work_day с person_work. Дни до обновления установки на версию с этим событием сюда не попали.');
  const dw = o.daily.work.slice(-56), lab = dw.map(x => dm(x[0]));
  B.push({ chart: { title: 'Работали за день, последние 56 дней', labels: lab, series: [{ name: 'Релизные установки', values: dw.map(x => x[1]) }], marks: recent.filter((r, i, a) => i === a.length - 1).map(r => ({ at: dm(r.day), text: r.tag })), note: 'Провалы приходятся на пятницу и субботу.' } });
  if (PD.by) B.push({ chart: { type: 'bar', title: 'Сколько дней из последних 7 человек работал', labels: ['1', '2', '3', '4', '5', '6', '7'], series: [{ name: 'Сейчас', values: PD.by.slice(1) }, ...(PDp.by ? [{ name: 'Неделей раньше', values: PDp.by.slice(1) }] : [])] } });
  h3('Кто остался и кто пропал за неделю');
  table(['Группа', 'Сейчас', 'Неделей раньше'], [['Работали на прошлой неделе', N(S.A), N(Sp.A)], ['Из них продолжили', frac(S.retained, S.A), frac(Sp.retained, Sp.A)], ['Пока неактивны', N(S.lost), N(Sp.lost)], ['Новые или вернувшиеся', N(S.fresh), N(Sp.fresh)], [`из них раньше не работали (видим с ${dm(S.lookback)})`, N(S.unseen), N(Sp.unseen)], ['из них вернулись после перерыва 14+ дней', N(S.returned14), N(Sp.returned14)]]);
  note('Оценка по множествам. «Неактивны» не значит «ушли»: отпуск, выходные и смена идентификатора выглядят одинаково.');
  h3('События за 28 дней');
  table(['Событие', 'Люди', 'Событий', 'Людей раньше', 'Событий раньше'], ['task_created', 'task_spawned', 'agent_launched', 'spawn_extra_agent', 'task_moved', 'task_deleted', 'project_added', 'session_recovered', 'heartbeat'].map(k => [k + (k === 'heartbeat' ? ' (только фон)' : ''), N(e(m, k).users), N(e(m, k).events), N(e(mp, k).users), N(e(mp, k).events)]));
  const pj = (o.projects ?? []).filter(r => /^[\d+-]+$/.test(r.d[0])).sort((a, b) => parseInt(a.d[0]) - parseInt(b.d[0]));
  if (pj.length) note(`Проектов у работавших за 28 дней: ${pj.map(r => `${r.d[0]}: ${r.m[0]}`).join('; ')}. Человек, чья корзина сменилась, учтён дважды.`);
  note(`Завершения: перемещение в «завершено» можно отличить только с 31.12, когда to_status завели в GA. Вчера ${N(d.completed.events)} завершений у ${N(d.completed.users)} человек. Отношение к созданным задачам не конверсия: завершают и старые.`);

  // ---- agents ----------------------------------------------------------------------------------
  h('4. Bobr и другие агенты');
  p(`Имя агента известно с ${dm(AGENT_START)}: раньше параметр не был заведён в GA. **Bobr занижен:** в релизах до v1.70.0 включительно событие шлёт только диалог запуска, чаты Bobr и первый экран не считаются. ${shipped ? 'Исправление уже в релизе; динамика вокруг обновления отражает и новый способ счёта.' : 'Исправление есть только в canary.'}`);
  for (const [name, a] of [[`Релизные установки, с ${dm(A.start)} по ${dm(A.end)}${A.partial ? ' (неполная неделя)' : ''}`, A], [`Вчера, ${dm(Y)}`, Ad]]) {
    const rows = Object.entries(a.by).filter(([, v]) => v.events).sort((x, y) => y[1].users - x[1].users || y[1].events - x[1].events || (x[0] < y[0] ? -1 : 1));
    if (!rows.some(r => r[0] === 'Bobr')) rows.push(['Bobr', { users: 0, events: 0 }]);
    table([name, 'Люди', 'Доля людей', 'Запуски', 'На человека', 'Доля известных запусков'], [...rows.map(([k, v]) => [label(k), N(v.users), P(rate(v.users, a.all.users)), N(v.events), X(rate(v.events, v.users)), P(rate(v.events, a.known.events))]), ['(not set)', N(a.notSet.users), P(rate(a.notSet.users, a.all.users)), N(a.notSet.events), X(rate(a.notSet.events, a.notSet.users)), `нет имени у ${P(rate(a.notSet.events, a.all.events))} всех`]]);
  }
  const rawB = o.agents.w.raw?.by.Bobr; if (rawB) note(`Все сборки вместе с canary: Bobr запускали ${N(rawB.users)}, запусков ${N(rawB.events)}. Canary почти целиком сборки разработчиков.`);
  const canRepeat = add(AGENT_START, 13) <= Y && o.agents.w_prev?.rel;
  p(canRepeat ? `Неделя к неделе: Bobr ${N(o.agents.w_prev.rel.by.Bobr?.users)} → ${N(bobr.users)}, Claude Code ${N(o.agents.w_prev.rel.by['Claude Code']?.users)} → ${N(A.by['Claude Code']?.users)}, Codex ${N(o.agents.w_prev.rel.by.Codex?.users)} → ${N(A.by.Codex?.users)}.` : `Повторное использование, удержание и переходы между агентами пока не измеряются: сравнимая история в две полные недели накопится ${dm(add(AGENT_START, 13))}.`);

  // ---- Windows ---------------------------------------------------------------------------------
  h('5. Windows против macOS и Linux');
  const osr = ['Windows', 'Macintosh', 'Linux'], F = PROFILE_START, T = (k, a, x) => { const t = total(c, k, a, Y, Y, isOs(x)); return frac(t.num, t.den); };
  table(['Показатель', ...osr.map(k => OSN[k])], [['Посетители сайта, 28 дней', ...osr.map(k => N(cell(st.os[0], k)[0]))], ['Новые установки, 28 дней', ...osr.map(k => N(inst(back(27), Y, isOs(k))))], ['Новые установки, раньше 28', ...osr.map(k => N(inst(back(55), back(28), isOs(k))))],
    [`Работали в день установки, с ${dm(F)}`, ...osr.map(k => T('work0', F, k))], [`D1, с ${dm(F)}`, ...osr.map(k => T('work1', F, k))], [`Вернулись за дни 1–7, с ${dm(F)}`, ...osr.map(k => T('work1_7', F, k))], ['Работали за 7 дней', ...osr.map(k => N(w.workOs[k] ?? 0))], ['Работали за 28 дней', ...osr.map(k => N(m.workOs[k] ?? 0))], ['Было за прошлые 28', ...osr.map(k => N(mp.workOs[k] ?? 0))],
    ['Столкнулись с ошибкой, 28 дней', ...osr.map(k => frac(cell(o.stability.m.hit, k)[0], cell(o.stability.m.base, k)[0]))], ['Было за прошлые 28', ...osr.map(k => frac(cell(o.stability.m_prev.hit, k)[0], cell(o.stability.m_prev.base, k)[0]))]]);
  note('Система посетителя, выбранный файл и система установленного приложения это три разных поля. Установки на Windows считаются по окну приложения, а не по браузеру.');
  const vs = (wn, os) => o.stability[wn].baseV.filter(r => r.d[1] === os).map(r => { const hit = o.stability[wn].hitV.find(x => x.d[0] === r.d[0] && x.d[1] === os)?.m ?? [0, 0]; return [r.d[0], N(r.m[0]), N(hit[0]), P(rate(hit[0], r.m[0])), N(hit[1])]; });
  h3('Ошибки на Windows по версиям, 28 дней'); table(['Версия', 'Установок', 'С ошибкой', 'Доля', 'Ошибок'], vs('m', 'Windows').slice(0, 8));

  // ---- stability -------------------------------------------------------------------------------
  h('6. Стабильность');
  const sw = o.stability.w, swp = o.stability.w_prev;
  table(['7 дней', 'Сейчас', 'Раньше'], [['Ошибка интерфейса', frac(sw.all.users, w.app), frac(swp.all.users, wp.app)], ['Всего ошибок', N(sw.all.events), N(swp.all.events)], ['Восстанавливали сессию', frac(sw.rec.users, w.app), frac(swp.rec.users, wp.app)], ['Восстановлений', N(sw.rec.events), N(swp.rec.events)]]);
  h3('Ошибки на macOS по версиям, 7 дней'); table(['Версия', 'Установок', 'С ошибкой', 'Доля', 'Ошибок'], vs('w', 'Macintosh').slice(0, 6));
  const src = (sw.src ?? []).filter(r => r.d[0] !== '(not set)');
  note(src.length ? `Источник ошибки известен только с 01.01: ${src.slice(0, 5).map(r => `${r.d[0]}, ${label(r.d[1])}, ${r.d[2]}, ${OSN[r.d[3]] ?? r.d[3]}: ${r.m[1]}`).join('; ')}.` : 'Источник и файл ошибки за эти дни не заполнены: параметры заведены в GA недавно.');
  const tb = (o.stability.m.backend ?? []).filter(r => !/not set/.test(r.d[0]) && /^[\w-]{1,20}$/.test(r.d[0] + r.d[2]));
  if (tb.length) note(`Где работают, 28 дней: ${tb.slice(0, 6).map(r => `${OSN[r.d[1]] ?? r.d[1]} ${r.d[2]}, ${r.d[0]}: ${r.m[0]}`).join('; ')}.`);
  note('Отказы на хосте, падения процесса и неудачные запуски агента сюда не попадают: app_exception видит только ошибки интерфейса.');

  // ---- comparisons -----------------------------------------------------------------------------
  h('7. Сравнения');
  const head = (a, b) => ['Показатель', a, b, 'Изменение', 'Относительно', 'Вывод'];
  h3(`${dm(Y)} и тот же день недели, ${dm(back(7))}`); table(head('Вчера', 'Неделю назад'), compare(pairs(d, dp, 'd', 'dp')));
  h3('7 дней и предыдущие 7'); table(head('7 дней', 'Раньше'), compare(weekRows));
  h3('28 дней и предыдущие 28'); table(head('28 дней', 'Раньше'), compare(monthRows));
  note('«Лучше» и «хуже» стоят только там, где разница больше случайного разброса (95%). Задачи и запуски «без вывода»: один активный человек меняет их на сотни. «Мало данных»: меньше 10 человек или меньше 30 в знаменателе. При десятке сравнений одно ложное срабатывание ожидаемо.');
  if (recent.length) note(`Релизы за две недели: ${recent.map(r => `${r.tag} ${dm(r.day)}`).join(', ')}.`);
  h3('По месяцам');
  table(['Месяц', 'Посетители', '«Скачать»', 'Установки', 'Работали', 'Другие страны', 'Задачи', 'Запуски'], Object.entries(o.months).map(([k, x]) => [month(k) + (x.segment === 'legacy' ? ' *' : '') + (x.end < monthEnd(x.start) ? ' (неполный)' : ''), N(x.home), N(x.download), x.start < monthStart(add(PROFILE_START, 4)) ? 'недоступно' : N(inst(x.start, x.end)), N(x.work), N(x.workExt), N(e(x, 'task_created').events), N(e(x, 'agent_launched').events)]));
  note('* До 28.08 канал сборки не передавался, сборки разработчиков попадают в счёт. Июль и август с осенью напрямую не сравнивать.');
  B.push({ chart: { title: 'Работали за месяц', labels: Object.keys(o.months).map(month), series: [{ name: 'Релизные установки', values: Object.values(o.months).map(x => x.work) }, { name: 'Все профили, с тестовыми', values: Object.values(o.months).map(x => x.workRaw) }] } });

  // ---- measurement -----------------------------------------------------------------------------
  h('8. Чему можно верить');
  if (o.controls.length) table([`Контрольная сумма ${o.controlRange.map(dm).join('–')}`, 'Ориентир', 'GA сейчас'], o.controls.map(x => [label(x.name), N(x.want), N(x.got)]));
  const ids = o.streams.filter(r => r.d[0] === Y.replaceAll('-', '')).map(r => `${{ [o.streamIds.site]: 'старый поток', [o.streamIds.app]: 'поток приложения' }[r.d[1]] ?? 'неизвестный поток'} ${N(r.m[1])} событий`);
  list([`Потоки вчера: ${ids.join(', ') || 'нет событий'}. ${shipped ? 'Релизы уже шлют события в новый поток.' : 'Новый поток приложения пока получает только canary.'}`, `Считаются окна выпущенных версий с известной страной. За 28 дней работали ${N(m.work)}, без фильтра ${N(m.workRaw)}: разница это тесты, CI, canary, разработка и вкладки удалённого доступа. Вкладок с работой: ${N(o.tabs.users)}.`,
    'Не видны: версии до v1.49.0 (они не сообщают канал), отказавшиеся от телеметрии, установки без окна (сервер плюс браузер), те, кого блокирует сеть. Несколько компьютеров одного человека это несколько человек.',
    `Открытия без фильтра за 28 дней: ${N(m.openRaw)}. Это тестовые профили, как рост не читать. С января 2027 сборки разработчиков молчат по умолчанию, поэтому базу открытий считать заново с 01.01.`,
    `Страна определяется по часовому поясу. ${o.homeCountry ? `На домашнюю страну приходится ${P(1 - rate(m.workExt, m.work))} базы за 28 дней, поэтому другие страны показаны отдельно.` : ''}`,
    `Последовательная воронка GA есть только в v1alpha, разрешён v1beta. Связь событий одного человека посчитана через пересечения уникальных, порядок задан датами.`,
    ...o.warnings.slice(0, 5).map(x => `Когорта ${x}: пересечение вне границ, обрезано.`)]);
  const wanted = Object.entries(o.wanted).filter(([, v]) => v === null).map(([k]) => k);
  h3('Чего не хватает (ничего не изменено)');
  list([...(wanted.length ? [`В GA не заведены параметры: ${wanted.join(', ')}. Без них нет Human WAB, ручных и автоматических запусков, времени до первой задачи. История до регистрации не восстановится.`] : []),
    shipped ? 'Релиз с новым счётом вышел: work_day, dev3_first_run и первые шаги можно включать в отчёт после сверки.' : 'Релиз с правками от 31.12 (work_day, dev3_first_run, первые шаги, счёт запусков на хосте) ещё не вышел. До него в релизах нет first_project_added, first_task_created, first_agent_launched, first_task_completed и install_thanks_view.',
    'После релиза день 0 и dev3_first_run надо сверить и только потом менять вход в когорту.']);
  if (o.newDims?.length) p(`Новые параметры в GA с прошлого отчёта: ${o.newDims.join(', ')}.`);
  if (o.missed?.length) p(`Пропущенные отчётные дни: ${o.missed.map(dm).join(', ')}. Их данные загружены сейчас и вошли в ряды и когорты.`);
  if (o.unavailable?.length) p(`GA не ответил на запросы: ${[...new Set(o.unavailable.map(x => x.key))].join(', ')}. Эти числа отсутствуют, а не равны нулю.`);

  const metrics = { d1_day_num: d1.day.num, d1_day_den: d1.day.den, d1_28_num: d1.m.num, d1_28_den: d1.m.den, d1_prev28_num: d1.mp.num, d1_prev28_den: d1.mp.den, d1_ext28_num: d1ext.num, d1_ext28_den: d1ext.den, activated_28: act.num, open1_28: open1.num, home_28: m.home, home_download_28: m.homeDownload, installs_1: ins.d, installs_7: ins.w, installs_28: ins.m, dab: d.work, wab: w.work, mab: m.work, wab_ext: w.workExt, human_wab: o.humanWab, retained_week: S.retained, lost_week: S.lost, fresh_week: S.fresh,
    days_per_person_7: rate(PD.personDays, PD.users), bobr_users_7: bobr.users, bobr_launches_7: bobr.events, agent_users_7: A?.all.users, agent_notset_7: A?.notSet.events, win_active_7: w.workOs.Windows ?? 0, win_active_28: m.workOs.Windows ?? 0, win_installs_28: winI, win_error_users_28: winErr[0], win_base_28: winErr[1], mac_error_users_28: macErr[0], mac_base_28: macErr[1], error_share_7: unstable('w'), raw_mab: m.workRaw, raw_open_28: m.openRaw };
  return { doc: { title: `Dev3 Daily · ${Y}`, subtitle: '', blocks: B }, metrics, summary };
}
