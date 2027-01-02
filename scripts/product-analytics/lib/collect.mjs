// Turns GA counts into metrics. People are linked only by set algebra on totalUsers: |A∩B| = |A|+|B|-|A∪B|.
import { add, addMonths, diff, monthEnd, monthStart, range, dashed } from './dates.mjs';
import { and, APP, DAY0, days, DOWNLOAD, ev, f, HOME_VIEW, HOST, LEGACY, not, or, REL, TABS, WORK } from './query.mjs';

export const DATA_START = '2026-07-01';
export const PROFILE_START = '2026-08-28'; // v1.49.0: build_channel, install_type, install_age_bucket
export const AGENT_START = '2026-12-31';   // customEvent:agent_name registered in GA
const OS = 'operatingSystem', VER = 'customUser:app_version';
const max = (a, b) => (a > b ? a : b);

// The user types an agent's name in builds up to 1.69.1: only names that ship with dev3 survive, the rest becomes one bucket.
export const HARNESSES = {
  'Bobr': ['builtin-dev3'], 'Claude Code': ['builtin-claude', 'Claude', 'Claude Code'], 'Codex': ['builtin-codex', 'Codex', 'OpenAI Codex'],
  'Cursor': ['builtin-cursor', 'Cursor Agent', 'Cursor'], 'Gemini': ['builtin-gemini', 'Gemini', 'Gemini CLI'], 'OpenCode': ['builtin-opencode', 'OpenCode'],
  'Oh My Pi': ['builtin-omp', 'Oh My Pi'], 'Pi': ['builtin-pi', 'Pi'], 'custom': ['custom'],
};
const KNOWN = new Map(Object.entries(HARNESSES).flatMap(([h, ids]) => ids.map(i => [i, h])));
export const harnessOf = s => (s === '(not set)' || s === '' ? '(not set)' : KNOWN.get(s) ?? (/^builtin-[a-z0-9-]{1,24}$/.test(s) ? s : 'other-name'));
const foldAgents = rows => { const m = new Map(); for (const r of rows) { const d = [...r.d.slice(0, -1), harnessOf(r.d.at(-1))], k = JSON.stringify(d), o = m.get(k) ?? { d, m: [0, 0] }; o.m[0] += r.m[0]; o.m[1] += r.m[1]; m.set(k, o); } return [...m.values()]; };
const slug = (s, r = /^[\w.@+-]{1,60}$/) => (s === '' || s === '(not set)' ? '(not set)' : r.test(s) ? s : '(hidden)');
const SOURCES = [['GitHub', /github/i], ['Reddit', /reddit/i], ['LinkedIn', /linkedin|lnkd/i], ['ChatGPT', /chatgpt|openai/i], ['ai-assistants', /claude|perplexity|gemini|copilot|grok|deepseek|mistral|poe\.com/i],
  ['Google', /google/i], ['other-search', /bing|duckduckgo|yandex|brave|ecosia|yahoo|baidu/i], ['social', /ycombinator|hckrnews|^t\.co|twitter|^x\.com|facebook|youtube|telegram|discord|slack|threads|bsky/i],
  ['ai-directories', /futurepedia|theresanaiforthat|taaft|toolify|producthunt|alternativeto|aitools|ai-?director|awesome|futuretools|topai|devhunt|uneed|saashub|libhunt|openalternative|^ai|\.ai$/i], ['Direct', /^\(direct\)$/]];
export const sourceOf = s => SOURCES.find(([, r]) => r.test(s))?.[0] ?? (s === '(not set)' || s === '' ? '(not set)' : 'other-sites');
const foldSources = rows => { const m = new Map(); for (const r of rows) { const k = sourceOf(r.d[0]), o = m.get(k) ?? { d: [k], m: [0, 0] }; o.m[0] += r.m[0]; o.m[1] += r.m[1]; m.set(k, o); } return [...m.values()]; };

export async function collect(run, Y, meta) {
  const q = (...a) => run.q(...a), n = (k, s, e, x) => run.count(k, s, e, x);
  const has = new Set(meta.dims), EXT = meta.homeCountry ? not(f('country', meta.homeCountry)) : undefined, controls = meta.controls;
  const out = { reportDate: Y, homeCountry: meta.homeCountry ?? null, streamIds: meta.streams ?? {}, windows: {}, months: {}, daily: {}, cohorts: [], warnings: [] };
  const back = k => add(Y, -k);
  const windows = {
    d: [Y, Y], d_prev: [back(7), back(7)], w: [back(6), Y], w_prev: [back(13), back(7)], m: [back(27), Y], m_prev: [back(55), back(28)],
  };
  const months = []; for (let i = 6; i >= 0; i--) { const s = addMonths(monthStart(Y), -i); if (s >= DATA_START) months.push([s, monthEnd(s) < Y ? monthEnd(s) : Y]); }

  // ---- activity, funnel and site, per window -------------------------------------------------
  const sorted = x => Object.fromEntries(Object.entries(x).sort(([a], [b]) => a < b ? -1 : 1));
  async function window(name, [s, e]) {
    const SEG = s < PROFILE_START ? LEGACY : REL;
    const opens = and(ev('page_view'), f('hostName', 'dev3.local'));
    const [raw, rel, ext, mau_os, evRel, evRaw, site, dl, siteOrDl, rawOpen, relOpen, completed, copy, both] = await Promise.all([
      n('work.raw', s, e, WORK), n('work.rel', s, e, and(WORK, SEG)), n('work.rel.ext', s, e, and(WORK, SEG, EXT)),
      q('work.rel.os', { start: s, end: e, dims: [OS], filter: and(WORK, SEG) }),
      q('events.rel', { start: s, end: e, dims: ['eventName'], filter: SEG }), q('events.raw', { start: s, end: e, dims: ['eventName'] }),
      n('site.home', s, e, HOME_VIEW), n('site.download', s, e, DOWNLOAD), n('site.home|download', s, e, or(HOME_VIEW, DOWNLOAD)),
      n('open.raw', s, e, opens), n('app.any.rel', s, e, and(APP, SEG)), n('completed.rel', s, e, and(SEG, or(ev('task_completed'), and(ev('task_moved'), f('customEvent:to_status', 'completed'))))),
      n('site.copy', s, e, and(ev('install_command_copy'), f('hostName', HOST))), n('site.home|copy', s, e, or(HOME_VIEW, and(ev('install_command_copy'), f('hostName', HOST)))),
    ]);
    const table = r => Object.fromEntries(r.filter(x => /^[a-z0-9_]{1,40}$/i.test(x.d[0])).map(x => [x.d[0], { users: x.m[0], events: x.m[1] }]));
    return { segment: SEG === REL ? 'release' : 'legacy', start: s, end: e, days: diff(e, s) + 1, workRaw: raw.users, work: rel.users, workExt: ext.users, workOs: Object.fromEntries(mau_os.map(r => [r.d[0], r.m[0]])),
      ev: table(evRel), evRaw: table(evRaw), home: site.users, homeViews: site.events, download: dl.users, downloadClicks: dl.events,
      homeDownload: site.users + dl.users - siteOrDl.users, openRaw: rawOpen.users, app: relOpen.users, completed, copy: copy.users, homeCopy: site.users + copy.users - both.users };
  }
  await Promise.all([...Object.entries(windows).map(async ([k, w]) => { out.windows[k] = await window(k, w); }),
    ...months.map(async w => { out.months[w[0].slice(0, 7)] = await window('month', w); })]);
  out.months = sorted(out.months);

  // ---- daily series ---------------------------------------------------------------------------
  // Chunked by month so that finished months stay cached.
  const series = async (key, filter, from = DATA_START) => {
    const parts = await Promise.all(months.filter(([, e]) => e >= from).map(([s, e]) => q(key, { start: max(s, from), end: e, dims: ['date'], filter })));
    const m = new Map(parts.flat().map(r => [dashed(r.d[0]), r.m])); return range(from, Y).map(d => [d, m.get(d)?.[0] ?? 0, m.get(d)?.[1] ?? 0]);
  };
  [out.daily.work, out.daily.workRaw, out.daily.home, out.daily.download, out.daily.openRaw, out.daily.all] = await Promise.all([
    series('daily.work.rel', and(WORK, REL), PROFILE_START), series('daily.work.raw', WORK), series('daily.home', HOME_VIEW), series('daily.download', DOWNLOAD),
    series('daily.open.raw', and(ev('page_view'), f('hostName', 'dev3.local'))), series('daily.all', undefined)]);

  // ---- newcomer cohorts -----------------------------------------------------------------------
  const cells = rows => new Map(rows.map(r => [r.d.join('|'), r.m[0]]));
  async function cohort(d) {
    const A = and(REL, DAY0, days(d)), P = and(REL, DAY0, days(max(add(d, -30), add(PROFILE_START, -1)), add(d, -1)));
    const last = [add(d, 30), Y].sort()[0], first = max(add(d, -30), add(PROFILE_START, -1));
    const u = (k, end, ...x) => q('cohort.' + k, { start: first, end, dims: [OS, 'country'], filter: x.length > 1 ? or(...x) : x[0] }).then(cells);
    const [p, pa] = await Promise.all([u('P', d, P), u('P|A', d, P, A)]);
    const size = new Map([...pa].map(([k, v]) => [k, v - (p.get(k) ?? 0)]).filter(([, v]) => v > 0));
    const row = { date: d, size: Object.fromEntries(size), hit: {} };
    if (!size.size) return row;
    const conds = { work0: [0, 0], work1: [1, 1], open1: [1, 1], work01: [0, 1], work1_7: [1, 7], work7: [7, 7], work14: [14, 14], work30: [30, 30], work1_30: [1, 30] };
    await Promise.all(Object.entries(conds).map(async ([name, [a, b]]) => {
      const end = add(d, b); if (end > Y) return;
      const X = name.startsWith('open') ? and(ev('page_view'), days(add(d, a))) : and(WORK, days(add(d, a), end));
      const [px, pax] = await Promise.all([u('P|' + name, end, P, X), u('P|A|' + name, end, P, A, X)]);
      // newcomers not in X = |P∪A∪X| - |P∪X|
      row.hit[name] = Object.fromEntries([...size].map(([k, v]) => [k, v - ((pax.get(k) ?? 0) - (px.get(k) ?? 0))]));
    }));
    for (const h of Object.values(row.hit)) for (const [k, v] of Object.entries(h)) if (v < 0 || v > row.size[k]) { out.warnings.push(d); h[k] = Math.min(Math.max(v, 0), row.size[k]); }
    return row;
  }
  const list = range(PROFILE_START, Y);
  for (let i = 0; i < list.length; i += 10) out.cohorts.push(...await Promise.all(list.slice(i, i + 10).map(cohort)));

  // ---- week structure ------------------------------------------------------------------------
  const week = async (e, keys) => {
    const b = add(e, -6), R = and(WORK, REL), W = (x, y) => and(R, days(x, y)), c = (k, s, x) => n('state.' + k, s, e, x).then(r => r.users);
    const s104 = max(add(b, -90), DATA_START);
    const [A, B, U, P14, P14B, P90, P90B] = await Promise.all([c('A', add(b, -7), W(add(b, -7), add(b, -1))), c('B', b, W(b, e)), c('A|B', add(b, -7), W(add(b, -7), e)),
      c('P14', add(b, -14), W(add(b, -14), add(b, -1))), c('P14|B', add(b, -14), W(add(b, -14), e)), c('P90', s104, W(s104, add(b, -1))), c('P90|B', s104, W(s104, e))]);
    const unseen = P90B - P90;
    return { start: b, end: e, A, B, U, retained: A + B - U, lost: U - B, fresh: U - A, unseen, returned14: P14B - P14 - unseen, lookback: s104 };
  };
  out.state = { now: await week(Y), prev: await week(back(7)) };

  // Exact distribution of work days: unions over all 127 subsets of a week, then Möbius inversion.
  const spread = async e => {
    const ds = range(add(e, -6), e), u = new Array(128).fill(0);
    await Promise.all(range(add(e, -6), e).length ? [...Array(127).keys()].map(async i => { const mask = i + 1; u[mask] = (await n('days.subset', ds[0], e, and(WORK, REL, f('date', ...ds.filter((_, j) => mask >> j & 1).map(x => x.replaceAll('-', '')))))).users; }) : []);
    const z = [...Array(128).keys()].map(S => u[127] - u[127 ^ S]); // users whose days all lie inside S
    for (let j = 0; j < 7; j++) for (let S = 0; S < 128; S++) if (S >> j & 1) z[S] -= z[S ^ (1 << j)];
    const by = Array(8).fill(0); z.forEach((v, S) => { by[[...S.toString(2)].filter(x => x === '1').length] += v; });
    const personDays = [...Array(7).keys()].reduce((a, j) => a + u[1 << j], 0);
    const ok = z.every(v => v >= 0) && by.reduce((a, v, k) => a + v * k, 0) === personDays;
    return { users: u[127], personDays, by: ok ? by : null, ok };
  };
  out.spread = { now: await spread(Y), prev: await spread(back(7)) };

  // ---- agents --------------------------------------------------------------------------------
  const L = ev('agent_launched'), AN = 'customEvent:agent_name';
  const agents = async ([s, e], seg) => {
    if (e < AGENT_START) return null;
    const from = max(s, AGENT_START), flt = x => and(L, seg, x);
    const [all, notSet, known, rows] = await Promise.all([n('agent.all', from, e, flt()), n('agent.notset', from, e, flt(f(AN, '(not set)', ''))), n('agent.known', from, e, flt(not(f(AN, '(not set)', '')))),
      q('agent.names', { start: from, end: e, dims: [AN], filter: flt(), sanitize: foldAgents })]);
    const by = {};
    await Promise.all([...new Set([...Object.keys(HARNESSES), ...rows.map(r => r.d[0])])].filter(h => h !== '(not set)').map(async h => {
      const row = rows.find(r => r.d[0] === h);
      const users = HARNESSES[h] && row ? (await n('agent.' + h, from, e, flt(f(AN, ...HARNESSES[h])))).users : row?.m[0] ?? 0;
      by[h] = { users, events: row?.m[1] ?? 0 };
    }));
    return { start: from, end: e, partial: from !== s, all, notSet, known, by };
  };
  out.agents = {};
  await Promise.all(Object.entries(windows).map(async ([k, w]) => { out.agents[k] = { rel: await agents(w, REL), raw: await agents(w, undefined) }; }));
  out.agentVersions = await q('agent.versions', { start: max(back(27), AGENT_START), end: Y, dims: [VER, AN], filter: and(L), sanitize: rows => foldAgents(rows.map(r => ({ d: [slug(r.d[0]), r.d[1]], m: r.m }))) });

  // ---- site ----------------------------------------------------------------------------------
  const siteHost = f('hostName', HOST);
  const site = async ([s, e]) => {
    const r = (k, dims, filter, o = {}) => q('site.' + k, { start: s, end: e, dims, filter, ...o });
    const [vs, ds, vc, dc, vo, do_, vdo, plat, platOs, target, sec, scroll, clips, film, events, version, thanks] = await Promise.all([
      r('src.home', ['sessionSource'], HOME_VIEW, { sanitize: foldSources }), r('src.download', ['sessionSource'], DOWNLOAD, { sanitize: foldSources }),
      r('country.home', ['country'], HOME_VIEW), r('country.download', ['country'], DOWNLOAD), r('os.home', [OS], HOME_VIEW), r('os.download', [OS], DOWNLOAD), r('os.home|download', [OS], or(HOME_VIEW, DOWNLOAD)),
      r('platform', ['customEvent:download_platform'], DOWNLOAD, { optional: true }), r('platform.os', ['customEvent:download_platform', OS], DOWNLOAD, { optional: true }),
      r('copy.target', ['customEvent:install_target'], and(ev('install_command_copy'), siteHost), { optional: true }), r('section', ['customEvent:section'], and(ev('section_view'), siteHost), { optional: true }),
      r('scroll', ['customEvent:percent'], and(ev('scroll_depth'), siteHost), { optional: true }), r('clip', ['customEvent:clip_name'], and(ev('clip_view'), siteHost), { optional: true }),
      r('film', ['eventName', 'customEvent:film_name'], and(ev('promo_video_play', 'promo_video_progress', 'promo_video_close'), siteHost), { optional: true }),
      r('events', ['eventName'], siteHost), r('version', ['date', 'customEvent:site_version'], HOME_VIEW, { optional: true }), r('thanks', ['date'], and(siteHost, ev('install_thanks_view')), {})]);
    return { start: s, end: e, sources: [vs, ds], countries: [vc, dc], os: [vo, do_, vdo], platform: plat, platformOs: platOs, target, sections: sec, scroll, clips, film, events, version, thanks };
  };
  [out.site, out.sitePrev] = [await site(windows.m), await site(windows.m_prev)];

  // ---- stability -----------------------------------------------------------------------------
  const ERR = ev('app_exception'), stab = async ([s, e]) => {
    const r = (k, dims, filter, o = {}) => q('err.' + k, { start: s, end: e, dims, filter, ...o });
    const base = s => (/^(\(not set\))?$/.test(s) ? s : (/[\w-]+\.(?:js|mjs|ts|tsx|html)\b/.exec(s)?.[0] ?? '(hidden)').replace(/-[A-Za-z0-9_-]{8}(?=\.\w+$)/, '-*'));
    const fileName = rows => rows.map(x => ({ d: [slug(x.d[0]), slug(base(x.d[1]), /^[\w.*-]{1,60}$/), slug(x.d[2]), slug(x.d[3], /^[\w ]{1,20}$/)], m: x.m }));
    const [all0, hit, baseV, hitV, rec, recOs, src, backend] = await Promise.all([
      r('base.os', [OS], and(REL, APP)), r('hit.os', [OS], and(REL, ERR)), r('base.ver', [VER, OS], and(REL, APP)), r('hit.ver', [VER, OS], and(REL, ERR)),
      n('recover', s, e, and(REL, ev('session_recovered'))), r('recover.os', [OS, 'customEvent:action'], and(REL, ev('session_recovered')), { optional: true }),
      r('source', ['customEvent:error_source', 'customEvent:error_file', VER, OS], and(REL, ERR), { optional: true, sanitize: fileName }),
      r('backend', ['customUser:terminal_backend', OS, 'customUser:cpu_arch'], and(REL, ev('page_view')), { optional: true })]);
    const all = await n('hit', s, e, and(REL, ERR));
    return { start: s, end: e, base: all0, hit, baseV, hitV, rec, recOs, src, backend, all };
  };
  out.stability = { w: await stab(windows.w), w_prev: await stab(windows.w_prev), m: await stab(windows.m), m_prev: await stab(windows.m_prev) };

  // ---- audience and measurement health ---------------------------------------------------------
  const [projects, countries, channels, streams, firstStart, newStream, versions, hosts] = await Promise.all([
    q('aud.projects', { start: back(27), end: Y, dims: ['customUser:project_count_bucket'], filter: and(WORK, REL), optional: true }),
    q('aud.country', { start: back(27), end: Y, dims: ['country'], filter: and(WORK, REL) }),
    q('health.channel', { start: back(27), end: Y, dims: ['customUser:build_channel', 'customUser:install_type'], filter: APP }),
    q('health.stream', { start: back(13), end: Y, dims: ['date', 'streamId'] }),
    q('first_start.steps', { start: back(27), end: Y, dims: ['customEvent:step'], filter: and(REL, ev('first_start')), optional: true }),
    meta.streams?.app ? q('stream.new', { start: max(back(27), AGENT_START), end: Y, dims: ['eventName', 'customUser:build_channel'], filter: f('streamId', meta.streams.app) }) : [],
    q('version.daily', { start: back(13), end: Y, dims: ['date', VER], filter: and(REL, APP) }),
    q('health.host', { start: back(27), end: Y, dims: ['streamId', 'hostName'] })]);
  out.countryDays = await q('check.country', { start: back(13), end: Y, dims: ['date', 'country'], filter: and(WORK, REL) });
  Object.assign(out, { projects, countries, channels, streams, firstStart, newStream, versions, hosts });

  // Turned on by themselves once someone registers these dimensions in GA.
  const wd = { person_work: 'customEvent:person_work', user_state: 'customEvent:user_state', days_in_week: 'customEvent:days_in_week', launch_source: 'customEvent:launch_source', created_by: 'customEvent:created_by', since_first_run: 'customEvent:since_first_run' };
  out.wanted = {};
  for (const [k, dim] of Object.entries(wd)) out.wanted[k] = has.has(dim) ? await q('wanted.' + k, { start: back(6), end: Y, dims: ['eventName', dim], filter: not(f(dim, '(not set)', '')), optional: true }) : null;
  // A registered parameter is empty until a published build sends it. Empty is not zero people, so it stays null.
  const day = and(ev('work_day'), REL), filled = has.has(wd.person_work) && (await n('human.known', back(6), Y, and(day, not(f(wd.person_work, '(not set)', ''))))).events > 0;
  out.humanWab = filled ? (await n('human.wab', back(6), Y, and(day, f(wd.person_work, 'true', '1')))).users : null;
  out.workDayUsers = (await n('work_day.users', back(6), Y, ev('work_day'))).users;

  // ---- controls ------------------------------------------------------------------------------
  // Totals checked by hand once. If GA changes them later, its history moved and comparisons are in doubt.
  const ctl = { home: and(ev('page_view'), f('hostName', HOST)), download: ev('download_click'), open: and(ev('page_view'), f('hostName', 'dev3.local')), task: ev('task_created'), agent: ev('agent_launched') };
  out.controls = controls ? await Promise.all(Object.entries(ctl).filter(([k]) => controls.users[k] != null).map(async ([k, x]) => ({ name: k, want: controls.users[k], got: (await n('ctl.' + k, controls.start, controls.end, x)).users }))) : [];
  out.controlRange = controls ? [controls.start, controls.end] : null;
  const naive = await Promise.all([n('ctl.task.rel', back(27), Y, and(REL, ev('task_created'))), n('ctl.agent.rel', back(27), Y, and(REL, ev('agent_launched')))]);
  out.tabs = await n('tabs.work', back(27), Y, and(WORK, TABS));
  out.controlUnion = { task: naive[0].users, agent: naive[1].users, union: out.windows.m.work };
  return out;
}

/** Totals for a span of cohorts. Only mature days count; `seg` picks OS|country cells. */
export function total(cohorts, cond, from, to, Y, seg = () => true) {
  let den = 0, num = 0, n = 0;
  for (const c of cohorts) {
    if (c.date < from || c.date > to) continue;
    const span = { work0: 0, work1: 1, open1: 1, work01: 1, work1_7: 7, work7: 7, work14: 14, work30: 30, work1_30: 30 }[cond] ?? 0;
    if (add(c.date, span) > Y) continue;
    n++;
    for (const [k, v] of Object.entries(c.size)) if (seg(...k.split('|'))) { den += v; num += cond ? c.hit[cond]?.[k] ?? 0 : 0; }
  }
  return { num, den, days: n, rate: den ? num / den : null };
}
/** Activated newcomers (worked on day 0) who worked again on day 1: |N∩W0|+|N∩W1|-|N∩(W0∪W1)|. */
export function activatedD1(cohorts, from, to, Y, seg) {
  const a = total(cohorts.filter(c => add(c.date, 1) <= Y), 'work0', from, to, Y, seg), b = total(cohorts, 'work1', from, to, Y, seg), u = total(cohorts, 'work01', from, to, Y, seg);
  const num = a.num + b.num - u.num; return { num, den: a.num, rate: a.num ? num / a.num : null };
}
export function wilson(k, n) { if (!n) return null; const z = 1.96, p = k / n, d = 1 + z * z / n, c = p + z * z / (2 * n), s = z * Math.sqrt(p * (1 - p) / n + z * z / (4 * n * n)); return [(c - s) / d, (c + s) / d]; }
