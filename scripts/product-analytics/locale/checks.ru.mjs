// What the first run had to find by hand. Each line says what to look at; silence means nothing unusual.
import { add, dashed } from '../lib/dates.mjs';
import { label, weekday } from './words.ru.mjs';
const median = a => { const s = [...a].sort((x, y) => x - y); return s.length ? s[s.length >> 1] : null; };
export function checks(o, { previous = null } = {}) {
  const Y = o.reportDate, out = [], say = (level, text) => out.push({ level, text });
  for (const c of o.controls) if (Math.abs(c.got - c.want) / c.want > .03) say('!', `Контроль «${label(c.name)}»: ${c.got} вместо ${c.want}. История в GA изменилась, сравнения под вопросом.`);
  // A pile of profiles from one country on one day is usually a VPN, a farm of tests or a script.
  const per = new Map(); for (const r of o.countryDays ?? []) { if (r.d[1] === o.homeCountry) continue; const a = per.get(r.d[1]) ?? []; a.push([dashed(r.d[0]), r.m[0]]); per.set(r.d[1], a); }
  for (const [country, a] of per) { const top = a.reduce((x, y) => y[1] > x[1] ? y : x), rest = a.filter(x => x !== top).reduce((s, x) => s + x[1], 0) / 13; if (top[1] >= 5 && top[1] > 4 * rest) say('!', `Всплеск: ${country}, ${top[0]}: ${top[1]} работавших, в остальные дни в среднем ${rest.toFixed(1)}. Проверьте версии и не принимайте за рост.`); }
  for (const c of o.cohorts.slice(-14)) { const by = {}; for (const [k, v] of Object.entries(c.size)) { const cn = k.split('|')[1]; if (cn !== o.homeCountry) by[cn] = (by[cn] ?? 0) + v; } for (const [cn, v] of Object.entries(by)) if (v >= 5) say('!', `Всплеск установок: ${cn}, ${c.date}: ${v}.`); }
  const day = o.daily.work.at(-1)?.[1], same = [7, 14, 21, 28].map(k => o.daily.work.find(x => x[0] === add(Y, -k))?.[1]).filter(v => v != null), mid = median(same);
  if (mid >= 10 && (day < mid * .6 || day > mid * 1.6)) say('!', `Работали ${day} при обычных ${mid} для дня «${weekday(Y)}». Праздник, сбой сбора или релиз?`);
  for (const id of new Set(o.streams.map(r => r.d[1]))) if (Object.keys(o.streamIds).length && !Object.values(o.streamIds).includes(id)) say('!', `Неизвестный поток GA: ${/^\d+$/.test(id) ? id : '?'}.`);
  const types = new Set(['source', 'tarball', 'brew-formula', 'brew-cask', 'path-copy', 'app-bundle', '(not set)', '']);
  for (const t of new Set((o.channels ?? []).map(r => r.d[1]))) if (!types.has(t) && /^[\w-]{1,30}$/.test(t)) say('i', `Новый install_type «${t}»: проверьте список packaged в lib/query.mjs.`);
  const live = (o.newStream ?? []).some(r => r.d[1] === 'stable' && r.d[0] === 'agent_launched');
  if (live && previous && !(previous.newStream ?? []).some(r => r.d[1] === 'stable' && r.d[0] === 'agent_launched')) say('!', 'Релизы впервые шлют события в новый поток. Сверьте день 0 с dev3_first_run, проверьте браузерный признак окна и скачок Bobr. См. docs/agents/analytics-guide.md, «When the release after v1.70.0 ships».');
  if (o.newDims?.length) say('!', `В GA завели параметры: ${o.newDims.join(', ')}. Блоки wanted и Human WAB включатся сами, текст отчёта проверьте.`);
  if (o.spread.now.by === null) say('!', 'Распределение рабочих дней не сошлось (сумма по множествам), в отчёте его нет.');
  if (o.missed?.length) say('i', `Пропущены дни: ${o.missed.join(', ')}. Ряды и когорты дозаполнены, отдельных отчётов за них нет.`);
  for (const w of o.warnings) say('i', `Когорта ${w}: пересечение вне границ, обрезано.`);
  for (const u of new Map((o.unavailable ?? []).map(x => [x.key, x])).values()) say('!', `GA отклонил запрос ${u.key}. Чаще всего это больше 9 измерений вместе с фильтром.`);
  return out;
}
