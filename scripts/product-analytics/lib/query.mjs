// Filters, segments and the caching query runner. A window is re-read until 8 days after its end.
import { add, compact, range, today } from './dates.mjs';
import { hash } from './store.mjs';
import { GaError } from './ga.mjs';

export const f = (n, ...v) => ({ filter: { fieldName: n, inListFilter: { values: v, caseSensitive: true } } });
export const ev = (...v) => f('eventName', ...v);
export const re = (n, value) => ({ filter: { fieldName: n, stringFilter: { matchType: 'FULL_REGEXP', value, caseSensitive: true } } });
export const and = (...e) => ({ andGroup: { expressions: e.filter(Boolean) } });
export const or = (...e) => ({ orGroup: { expressions: e } });
export const not = e => ({ notExpression: e });
export const days = (a, b = a) => f('date', ...range(a, b).map(compact));

export const HOST = 'dev3.h0x91b.com';
export const WORK = ev('task_created', 'agent_launched');
export const DESKTOP = ['Macintosh', 'Windows', 'Linux'];
export const APP = and(not(f('hostName', HOST, 'localhost', '127.0.0.1')), not(ev('first_visit', 'session_start', 'download_click', 'click', 'scroll')));
const ver = 'customUser:app_version', chan = 'customUser:build_channel', inst = 'customUser:install_type';
const realVersion = and(re(ver, '[0-9]+\\.[0-9]+\\.[0-9]+'), not(re(ver, '(0\\.0\\.0|99\\..*)')));
const packaged = f(inst, 'tarball', 'brew-formula', 'brew-cask', 'path-copy', 'app-bundle', 'winget', 'scoop', 'windows-installer', 'installer');
/**
 * The app's own window, told by its web engine. A browser tab of `dev3 remote` had its own client id before the
 * host took over identity (main, 2026-12-31), so each new tab looked like one more person.
 */
const WINDOW = or(...[['Macintosh', 'Mozilla Compatible Agent'], ['Windows', 'Edge'], ['Linux', 'Safari']].map(([os, b]) => and(f('operatingSystem', os), f('browser', b))));
const KNOWN_COUNTRY = not(f('country', '(not set)', ''));
const PUBLISHED = or(and(f(chan, 'stable'), or(realVersion, f(ver, 'unknown', '(not set)', ''))), and(f(chan, 'prod'), packaged));
/** GA allows 9 dimensions per request, those in the filter included: REL alone takes 6.
 *  Builds before v1.49.0 report no channel and are left out. Desktop windows of published builds with a known country: drops dev, canary, unknown, QA, CI and remote tabs. */
export const REL = and(PUBLISHED, WINDOW, KNOWN_COUNTRY);
/** Before v1.49.0 (2026-08-28) GA has no build_channel: developers' builds cannot be told from releases. */
export const LEGACY = and(realVersion, WINDOW, KNOWN_COUNTRY);
/** People who use a published build through a browser. Identities here are tabs, not people. */
export const TABS = and(PUBLISHED, not(WINDOW), KNOWN_COUNTRY);
export const DAY0 = f('customUser:install_age_bucket', 'day-0');
export const HOME_VIEW = and(ev('page_view'), f('hostName', HOST), f('pagePath', '/', '/index.html'));
export const DOWNLOAD = and(ev('download_click'), f('hostName', HOST));

const SETTLE = 8;
// Bump when a `sanitize` function changes: cached rows hold its old labels.
const LABELS = 2;
// GA returns equal rows in any order; without a tie-break every rerun would look like new data.
const order = rows => rows.sort((a, b) => b.m[0] - a.m[0] || b.m[1] - a.m[1] || (a.d.join('|') < b.d.join('|') ? -1 : 1));
// GA strings are untrusted: control characters go, length is capped.
const clean = s => s.replace(/[\u0000-\u001f\u007f-\u009f\u2028\u2029]/g, ' ').slice(0, 120);

export class Runner {
  constructor(ga, store, { refresh = false, concurrency = 6 } = {}) {
    Object.assign(this, { ga, store, refresh, today: today(), pending: [], cached: 0, fetched: 0, unavailable: [], memo: new Map(), slots: concurrency, wait: [] });
  }
  async #slot(fn) {
    if (this.slots > 0) this.slots--; else await new Promise(r => this.wait.push(r));
    try { return await fn(); } finally { const next = this.wait.shift(); if (next) next(); else this.slots++; }
  }
  /** rows: [{d:[...], m:[users, events]}], or null when GA cannot answer this query at all. */
  q(key, { start, end, dims = [], filter, metrics = ['totalUsers', 'eventCount'], sanitize, optional = false }) {
    const query = { dateRanges: [{ startDate: start, endDate: end }], dimensions: dims.map(name => ({ name })), metrics: metrics.map(name => ({ name })), ...(filter ? { dimensionFilter: filter } : {}) };
    const text = JSON.stringify(query), qhash = hash(sanitize ? `${LABELS}:${text}` : text);
    if (!this.memo.has(qhash)) this.memo.set(qhash, this.#slot(() => this.#run(key, query, text, qhash, start, end, sanitize, optional)));
    return this.memo.get(qhash);
  }
  async #run(key, query, text, qhash, start, end, sanitize, optional) {
    const old = this.store.latest(qhash);
    if (!this.refresh && old?.rows && old.fetched_day >= add(end, SETTLE)) { this.cached++; return order(JSON.parse(old.rows)); }
    const now = () => ({ fetchedAt: new Date().toISOString(), fetchedDay: today() });
    try {
      const r = await this.ga.report(query);
      if (r.flags.timeZone && r.flags.timeZone !== 'Asia/Jerusalem') throw new GaError('UNEXPECTED_TIMEZONE');
      if (r.flags.truncated) throw new GaError('INCOMPLETE_PAGES');
      let rows = r.rows.map(x => ({ d: x.d.map(clean), m: x.m }));
      if (sanitize) rows = sanitize(rows);
      order(rows);
      this.fetched++;
      this.pending.push({ qhash, qkey: key, start, end, query: text, rows: JSON.stringify(rows), flags: JSON.stringify({ ...r.flags, rowCount: r.rowCount }), ...now() });
      return rows;
    } catch (e) {
      if (optional && e instanceof GaError && e.status === 400) {
        this.unavailable.push({ key, code: e.code, field: e.field });
        this.pending.push({ qhash, qkey: key, start, end, query: text, rows: null, flags: null, unavailable: e.code, ...now() });
        return null;
      }
      if (e instanceof GaError) e.query = key;
      throw e;
    }
  }
  async count(key, start, end, filter) { const r = await this.q(key, { start, end, filter }); return { users: r[0]?.m[0] ?? 0, events: r[0]?.m[1] ?? 0 }; }
}
