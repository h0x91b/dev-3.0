// Offline checks with a fake GA: linking math, failure keeps history, idempotency, lock, escaping. No network, no secrets.
import assert from 'node:assert/strict'; import { spawnSync } from 'node:child_process'; import { fileURLToPath } from 'node:url';
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, symlinkSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os'; import { join } from 'node:path';
import { main } from './run.mjs'; import { Ga, GaError } from './lib/ga.mjs'; import { Store } from './lib/store.mjs';
import { total, harnessOf, sourceOf } from './lib/collect.mjs'; import { toHtml } from './lib/render.mjs'; import { add, range } from './lib/dates.mjs';

// People are rows; the fake evaluates the real filters over them, so unions are true unions.
const Y = '2027-01-01', base = { 'customUser:build_channel': 'stable', 'customUser:app_version': '1.69.1', operatingSystem: 'Macintosh', browser: 'Mozilla Compatible Agent', country: 'Homeland', hostName: '(not set)', streamId: '1' };
const rows = [], put = (user, day, eventName, extra = {}) => rows.push({ ...base, user, date: day.replaceAll('-', ''), eventName, ...extra });
const day0 = { 'customUser:install_age_bucket': 'day-0' };
for (let i = 0; i < 20; i++) { put(`n${i}`, '2026-12-20', 'page_view', day0); if (i < 8) put(`n${i}`, '2026-12-20', 'task_created', day0); if (i < 5 || i === 15) put(`n${i}`, '2026-12-21', 'agent_launched'); if (i > 15) put(`n${i}`, '2026-12-21', 'page_view', day0); }
put('tab', '2026-12-21', 'task_created', { browser: 'Chrome' }); put('qa', '2026-12-21', 'task_created', { 'customUser:build_channel': 'unknown', 'customUser:app_version': 'unknown-1.69.1' });
for (const d of range('2026-12-26', Y)) put('steady', d, 'task_created'); put('steady', Y, 'agent_launched', { 'customEvent:agent_name': '<img src=x onerror=alert(1)>' });
const match = (f, r) => f.andGroup ? f.andGroup.expressions.every(x => match(x, r)) : f.orGroup ? f.orGroup.expressions.some(x => match(x, r)) : f.notExpression ? !match(f.notExpression, r)
  : (v => f.filter.inListFilter ? f.filter.inListFilter.values.includes(v) : new RegExp(`^(?:${f.filter.stringFilter.value})$`).test(v))(r[f.filter.fieldName] ?? '(not set)');
class Fake { stats = { requests: 0 }; failAfter = Infinity; code = 'NETWORK';
  async metadata() { return { dimensions: [{ apiName: 'date' }, { apiName: 'customEvent:person_work' }] }; }
  async report(q) { if (++this.stats.requests > this.failAfter) throw new GaError(this.code);
    const { startDate: a, endDate: b } = q.dateRanges[0], g = new Map();
    for (const r of rows) { const d = r.date.replace(/(....)(..)(..)/, '$1-$2-$3'); if (d < a || d > b || (q.dimensionFilter && !match(q.dimensionFilter, r))) continue; const k = JSON.stringify(q.dimensions.map(x => r[x.name] ?? '(not set)')), o = g.get(k) ?? { u: new Set(), n: 0 }; o.u.add(r.user); o.n++; g.set(k, o); }
    return { rows: [...g].map(([k, o]) => ({ d: JSON.parse(k), m: [o.u.size, o.n] })), flags: { timeZone: 'Asia/Jerusalem' }, rowCount: g.size }; } }

assert.throws(() => new Ga(), /NO_LOCAL_SETUP/); // code from git alone reaches nothing
const dir = mkdtempSync(join(tmpdir(), 'dev3-analytics-test-'));
try {
  writeFileSync(join(dir, 'calendar.json'), JSON.stringify([{ from: '2026-12-31', to: null, text: 'holiday' }, { from: '2026-01-01', to: '2026-01-02', text: 'long ago' }]));
  symlinkSync(fileURLToPath(new URL('.', import.meta.url)), join(dir, 'link')); // started through a symlink it must still run, never exit 0 in silence
  const env = { ...process.env }; delete env.DEV3_ANALYTICS_HOME;
  const cli = spawnSync(process.execPath, ['--no-warnings', join(dir, 'link', 'run.mjs')], { env, encoding: 'utf8' });
  assert.equal(cli.status, 2); assert.ok(cli.stdout.includes('NO_LOCAL_SETUP'));
  const first = await main({ dir, ga: new Fake(), date: Y });
  assert.ok(first.ok, JSON.stringify(first));
  const data = JSON.parse(readFileSync(join(first.dir, 'data.json')));
  const at = k => { const t = total(data.cohorts, k, '2026-12-20', '2026-12-20', Y); return [t.num, t.den]; };
  assert.deepEqual(at('work0'), [8, 20]); assert.deepEqual(at('work1'), [6, 20]);       // opening again is not work
  assert.equal(total(data.cohorts, null, '2026-08-28', Y, Y).den, 20);                    // day-0 seen on two days counts once
  assert.equal(data.windows.w_prev.work, 9); assert.equal(data.windows.w_prev.workRaw, 11); // a tab and a QA build are left out
  assert.deepEqual(data.spread.now.by, [0, 0, 0, 0, 0, 0, 0, 1]);
  assert.equal(total(data.cohorts, 'work14', '2026-12-20', '2026-12-20', Y).den, 0);      // not mature is not zero
  assert.equal(data.humanWab, null);                                                     // registered but never sent is not zero
  const html = readFileSync(join(first.dir, 'dashboard.html'), 'utf8');
  assert.ok(!html.includes('<img') && !JSON.stringify(data).includes('onerror'));
  assert.ok(!/<script|https?:|src=|url\(/i.test(html));
  assert.ok(first.summary.at(-1).includes('holiday') && !first.summary.at(-1).includes('long ago'));
  const again = await main({ dir, ga: new Fake(), date: Y });
  assert.ok(again.unchanged && again.dir === first.dir);

  const sums = () => { const s = new Store(dir, { backup: false }); const r = [s.db.prepare('SELECT COUNT(*) n FROM reports').get().n, s.integrity(), s.lastReport(Y).content_hash]; s.close(); return r; };
  const before = sums(), latest = readFileSync(join(dir, 'latest.json'), 'utf8');
  for (const [code, failAfter] of [['NETWORK', 40], ['RESOURCE_EXHAUSTED', 3], ['LOGIN_REQUIRED', 0]]) {
    const ga = new Fake(); ga.failAfter = failAfter; ga.code = code;
    const bad = await main({ dir, ga, date: Y, refresh: true });
    assert.equal(bad.ok, false); assert.equal(bad.code, code); assert.ok(readFileSync(bad.file, 'utf8').includes(code));
    assert.deepEqual(sums(), before); assert.equal(readFileSync(join(dir, 'latest.json'), 'utf8'), latest); assert.equal(readFileSync(join(first.dir, 'dashboard.html'), 'utf8'), html);
  }
  writeFileSync(join(dir, 'data', 'run.lock'), String(process.pid));
  assert.equal((await main({ dir, ga: new Fake(), date: Y })).code, 'ALREADY_RUNNING');
  writeFileSync(join(dir, 'data', 'run.lock'), '999999'); assert.ok((await main({ dir, ga: new Fake(), date: Y })).ok); // dead owner
  assert.equal((await main({ dir, ga: new Fake(), date: '2026-06-30' })).code, 'NO_FRESH_DATA'); // silence is not zero
  assert.equal(readdirSync(join(dir, 'reports')).filter(f => f.startsWith('.tmp')).length, 0);
  assert.equal(harnessOf('Typed by a person'), 'other-name'); assert.equal(sourceOf('chatgpt.com'), 'ChatGPT');
  assert.equal(add('2026-10-25', 1), '2026-10-26'); assert.equal(add('2027-03-26', -1), '2027-03-25');
  assert.ok(!toHtml({ title: '<b>', subtitle: '', blocks: [{ table: { head: ['x'], rows: [['"><svg onload=1>']] } }] }).includes('<svg onload'));
  console.log('OK: self-test passed');
} finally { rmSync(dir, { recursive: true, force: true }); }
