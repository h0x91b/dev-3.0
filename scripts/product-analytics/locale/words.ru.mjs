// Russian words of the report. Code and comments stay English, like the app's own translations.
export const weekday = d => ['вс', 'пн', 'вт', 'ср', 'чт', 'пт', 'сб'][new Date(d + 'T00:00:00Z').getUTCDay()];
const LABELS = {
  custom: 'Свой агент', 'other-name': 'Другое имя', 'ai-assistants': 'Другие ИИ-ассистенты', 'other-search': 'Другой поиск', social: 'Hacker News / X / соцсети', 'ai-directories': 'Каталоги ИИ', 'other-sites': 'Прочие сайты',
  '(hidden)': '(скрыто)', home: 'Сайт, посетители', download: 'download_click', open: 'Открытия приложения', task: 'Создали задачу', agent: 'Запустили агента',
};
export const label = s => LABELS[s] ?? s;
export const HINT = {
  NO_LOCAL_SETUP: 'Нет закрытой папки с local.mjs. Код из git сам к GA не ходит, см. docs/agents/analytics-guide.md.',
  LOGIN_REQUIRED: 'Нужен повторный вход в Google: доступ OAuth (режим Testing) истёк или отозван.',
  ALREADY_RUNNING: 'Другой запуск ещё идёт, этот ничего не делал.', RESOURCE_EXHAUSTED: 'Исчерпана квота GA4 Data API. Повторить позже: уже загруженное сохранено.',
  NO_FRESH_DATA: 'GA ещё не отдаёт ни одного события за отчётный день. Это не ноль, а отсутствие данных.', NETWORK: 'Нет связи с Google.', TIMEOUT: 'Google не ответил вовремя.', PERMISSION_DENIED: 'Google отказал в чтении ресурса.',
};
/** Error report. No raw error text, only our codes. */
export const failure = (Y, e, code, fetched, save) => `# Dev3 Daily · ${Y} · отчёт не построен\n\n- Код: ${code}${e.status ? ` (HTTP ${e.status})` : ''}${e.field ? `, поле ${e.field}` : ''}${e.query ? `, запрос ${e.query}` : ''}\n- ${HINT[code] ?? 'Сбой инструмента или API. Нули в отчёт не подставлены.'}\n- Прежние отчёты и история не изменены.\n- Успешно загружено до сбоя: ${fetched} запросов${save ? ', сохранены и не будут запрошены заново, если окно уже устоялось' : ''}.\n`;
export const subtitle = (Y, revision, version) => `Отчётный день ${Y}, ревизия ${revision}, построен ${new Date().toLocaleString('ru-RU', { timeZone: 'Asia/Jerusalem' })} по Израилю. Инструмент ${version}. Только агрегаты.`;
/** Ready to send to the coordinator as it is. */
export const message = (Y, dir, summary, notes, found) => [`Dev3 Daily за ${Y}. Данные за последний день предварительные.`, ...summary.map(x => `- ${x}`),
  ...(notes?.facts?.length ? ['', 'Проверено:', ...notes.facts.map(x => `- ${x}`)] : []), ...(notes?.hypotheses?.length ? ['', 'Гипотезы:', ...notes.hypotheses.map(x => `- ${x}`)] : []), ...(notes?.recommendations?.length ? ['', 'Рекомендации:', ...notes.recommendations.slice(0, 3).map((x, i) => `${i + 1}. ${x}`)] : []),
  ...(found.length ? ['', 'Обратить внимание:', ...found.map(x => `- ${x.text}`)] : []), '', `Отчёт: ${dir}/report.md`, `Дашборд: ${dir}/dashboard.html`].join('\n') + '\n';
