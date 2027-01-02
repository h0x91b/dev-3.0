#!/usr/bin/env node
// Daily local analytics of dev3. Usage: node run.mjs [--date YYYY-MM-DD] [--refresh] [--render-only]
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, renameSync, rmSync, writeFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { Ga, GaError } from './lib/ga.mjs';
import { hash, Store } from './lib/store.mjs';
import { Runner } from './lib/query.mjs';
import { collect } from './lib/collect.mjs';
import { build } from './locale/report.ru.mjs';
import { failure, message, subtitle } from './locale/words.ru.mjs';
import { toHtml, toMarkdown } from './lib/render.mjs';
import { checks } from './locale/checks.ru.mjs';
import { add, isDay, range, today } from './lib/dates.mjs';

export const TOOL_VERSION = '1.3.0';
/** The private folder: `local.mjs`, history and reports. Never the folder of this code. */
const HOME = process.env.DEV3_ANALYTICS_HOME ? resolve(process.env.DEV3_ANALYTICS_HOME) : null;
const COMMIT = /^[0-9a-f]{40}$/.test(process.env.DEV3_ANALYTICS_COMMIT ?? '') ? process.env.DEV3_ANALYTICS_COMMIT.slice(0, 10) : 'local';
const atomic = (file, text) => { const tmp = `${file}.tmp-${process.pid}`; writeFileSync(tmp, text, { mode: 0o600 }); renameSync(tmp, file); };
const readJson = (file, fallback) => { try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; } };

function lock(dir) {
  const file = join(dir, 'data', 'run.lock');
  for (let i = 0; i < 2; i++) {
    try { writeFileSync(file, String(process.pid), { flag: 'wx', mode: 0o600 }); return () => rmSync(file, { force: true }); } catch (e) { if (e.code !== 'EEXIST') throw e; }
    const pid = Number(readFileSync(file, 'utf8')); let alive = true;
    try { process.kill(pid, 0); } catch (e) { alive = e.code === 'EPERM'; }
    if (pid && alive) throw new GaError('ALREADY_RUNNING');
    rmSync(file, { force: true });
  }
  throw new GaError('ALREADY_RUNNING');
}

/** Without the private folder nothing is read, sent or written. */
export async function loadLocal() {
  const file = HOME && join(HOME, 'local.mjs');
  if (!file || !existsSync(file)) throw new GaError('NO_LOCAL_SETUP');
  return import(pathToFileURL(file));
}

export async function main({ dir = HOME, local, ga = new Ga(local), date, refresh = false, renderOnly = false, log = console.log } = {}) {
  for (const d of ['data', 'reports', 'reports/errors', 'backups', 'notes', 'queue', 'logs']) mkdirSync(join(dir, d), { recursive: true, mode: 0o700 });
  const startedAt = new Date().toISOString(), Y = date ?? add(today(), -1);
  if (!isDay(Y) || Y >= today()) throw new GaError('BAD_DATE');
  let unlock, store, run;
  const fail = (e, save) => {
    const code = e instanceof GaError ? e.code : 'INTERNAL';
    if (!(e instanceof GaError)) writeFileSync(join(dir, 'logs', 'internal-error.log'), `${startedAt} ${String(e?.stack).slice(0, 4000)}\n`, { mode: 0o600 });
    const file = join(dir, 'reports', 'errors', `${Y}-${startedAt.replace(/[:.]/g, '-')}.md`);
    atomic(file, failure(Y, e, code, run?.fetched ?? 0, save));
    return { ok: false, code, file };
  };
  try {
    unlock = lock(dir);
    store = new Store(dir);
    const previous = store.lastReport(Y);
    let data;
    if (renderOnly) { if (!previous) throw new GaError('NOTHING_TO_RENDER'); data = readJson(join(dir, previous.dir, 'data.json')); if (!data) throw new GaError('NOTHING_TO_RENDER'); }
    else {
      const last = store.lastOkDate();
      run = new Runner(ga, store, { refresh });
      const md = await ga.metadata(), dims = md.dimensions.map(d => d.apiName).filter(n => /^[A-Za-z0-9:_]+$/.test(n));
      const fresh = await run.count('health.fresh', Y, Y, undefined);
      if (!fresh.events) throw new GaError('NO_FRESH_DATA');
      data = await collect(run, Y, { dims, homeCountry: local?.homeCountry, streams: local?.streams, controls: local?.controls });
      const custom = dims.filter(d => d.startsWith('custom')).sort(), old = previous ?? (last && store.lastReport(last));
      const before = old ? readJson(join(dir, old.dir, 'data.json'))?.customDims : null;
      Object.assign(data, { customDims: custom, newDims: before ? custom.filter(d => !before.includes(d)) : [], missed: last && last < add(Y, -1) ? range(add(last, 1), add(Y, -1)) : [], unavailable: run.unavailable, ga: { ...ga.stats, fetched: run.fetched, cached: run.cached } });
    }
    const lastDir = store.db.prepare('SELECT dir FROM reports WHERE report_date<? ORDER BY report_date DESC, revision DESC LIMIT 1').get(Y)?.dir;
    const found = checks(data, { previous: lastDir ? readJson(join(dir, lastDir, 'data.json')) : null });
    const releases = readJson(join(dir, 'data', 'releases.json'), []), notes = readJson(join(dir, 'notes', `${Y}.json`), null), calendar = readJson(join(dir, 'calendar.json'), []);
    const { doc, metrics, summary } = build(data, { releases, notes, calendar, toolVersion: TOOL_VERSION });
    const content = hash(JSON.stringify(doc.blocks));
    if (previous?.content_hash === content) {
      if (!renderOnly) store.commit({ reportDate: Y, startedAt, status: 'unchanged', toolVersion: `${TOOL_VERSION}+${COMMIT}`, stats: data.ga }, run.pending, metrics, null);
      return { ok: true, unchanged: true, dir: join(dir, previous.dir), checks: found, summary };
    }
    const revision = (previous?.revision ?? 0) + 1, rel = join('reports', Y, `r${revision}`), final = join(dir, rel);
    mkdirSync(dirname(final), { recursive: true, mode: 0o700 });
    if (existsSync(final)) renameSync(final, `${final}.orphan-${Date.now()}`);
    const tmp = mkdtempSync(join(dir, 'reports', '.tmp-'));
    doc.subtitle = subtitle(Y, revision, `${TOOL_VERSION} (${COMMIT})`);
    for (const [name, text] of Object.entries({ 'report.md': toMarkdown(doc), 'dashboard.html': toHtml(doc), 'data.json': JSON.stringify(data), 'message.txt': message(Y, final, summary, notes, found), 'summary.json': JSON.stringify({ reportDate: Y, revision, metrics, summary }, null, 1) })) writeFileSync(join(tmp, name), text, { mode: 0o600 });
    renameSync(tmp, final);
    try { store.commit({ reportDate: Y, startedAt, status: 'ok', toolVersion: `${TOOL_VERSION}+${COMMIT}`, stats: data.ga }, run?.pending ?? [], metrics, { revision, hash: content, dir: rel }); }
    catch (e) { rmSync(final, { recursive: true, force: true }); throw e; }
    if (Y >= (readJson(join(dir, 'latest.json'), {}).reportDate ?? '')) atomic(join(dir, 'latest.json'), JSON.stringify({ reportDate: Y, revision, dir: final }, null, 1));
    return { ok: true, dir: final, checks: found, summary };
  } catch (e) {
    let saved = false;
    if (store && run?.pending.length) try { store.commit({ reportDate: Y, startedAt, status: 'failed', toolVersion: `${TOOL_VERSION}+${COMMIT}`, errorCode: e instanceof GaError ? e.code : 'INTERNAL', stats: ga.stats }, run.pending, {}, null); saved = true; } catch { /* the history stays as it was */ }
    return fail(e, saved);
  } finally {
    store?.close(); unlock?.();
    for (const f of readdirSync(join(dir, 'reports')).filter(f => f.startsWith('.tmp-'))) if (unlock) rmSync(join(dir, 'reports', f), { recursive: true, force: true });
  }
}

// Real path: the launcher's temporary folder sits behind a symlink on macOS, and a mismatch would exit 0 without a report.
if (process.argv[1] && realpathSync(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const arg = k => { const i = process.argv.indexOf(k); return i > 0 ? process.argv[i + 1] : undefined; };
  const t = Date.now(), r = await loadLocal().then(local => main({ local, date: arg('--date'), refresh: process.argv.includes('--refresh'), renderOnly: process.argv.includes('--render-only') })).catch(e => ({ ok: false, code: e.code ?? 'INTERNAL' }));
  console.log(JSON.stringify({ ...r, seconds: Math.round((Date.now() - t) / 1000) }, null, 1));
  process.exitCode = r.ok ? 0 : 2;
}
