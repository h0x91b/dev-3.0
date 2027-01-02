#!/usr/bin/env node
// One-off question to GA without writing a script; needs the private folder. Counts only, strings are cut. Example:
//   ./analytics.sh probe --from 2026-12-05 --to 2027-01-01 --dims date,customUser:app_version --events app_exception --seg REL --os Windows
// --seg REL|TABS|LEGACY|none  --events a,b|WORK  --os  --country  --where dim=value (repeatable)  --limit 40
import { Ga } from './lib/ga.mjs';
import { loadLocal } from './run.mjs';
import * as Q from './lib/query.mjs';
const a = process.argv.slice(2), all = k => a.flatMap((x, i) => x === k ? [a[i + 1]] : []), one = (k, d) => all(k)[0] ?? d;
const from = one('--from'), to = one('--to', from), dims = one('--dims', '').split(',').filter(Boolean), seg = one('--seg', 'REL'), events = one('--events'), limit = Number(one('--limit', '40'));
if (!from || !/^\d{4}-\d\d-\d\d$/.test(from + '') || !/^\d{4}-\d\d-\d\d$/.test(to)) { console.error('need --from YYYY-MM-DD [--to ...]'); process.exit(2); }
if (dims.some(d => /pageLocation|fullPageUrl|pageReferrer|QueryString|linkUrl|userId/i.test(d))) { console.error('URLs and user ids are off limits'); process.exit(2); }
const parts = [seg === 'none' ? null : Q[seg], events === 'WORK' ? Q.WORK : events ? Q.ev(...events.split(',')) : null, one('--os') ? Q.f('operatingSystem', one('--os')) : null, one('--country') ? Q.f('country', one('--country')) : null,
  ...all('--where').map(x => Q.f(x.slice(0, x.indexOf('=')), x.slice(x.indexOf('=') + 1)))].filter(Boolean);
try {
  const r = await new Ga(await loadLocal()).report({ dateRanges: [{ startDate: from, endDate: to }], dimensions: dims.map(name => ({ name })), metrics: [{ name: 'totalUsers' }, { name: 'eventCount' }], ...(parts.length ? { dimensionFilter: Q.and(...parts) } : {}) });
  r.rows.sort((x, y) => dims[0]?.startsWith('date') ? (x.d[0] < y.d[0] ? -1 : 1) : y.m[0] - x.m[0]);
  console.log([...dims, 'users', 'events'].join(' | ')); for (const x of r.rows.slice(0, limit)) console.log([...x.d.map(s => s.replace(/[^\p{L}\p{N} ().,_*/+-]/gu, '?').slice(0, 60)), ...x.m].join(' | '));
  console.log(`(${Math.min(limit, r.rows.length)} of ${r.rowCount} rows${r.flags.sampled ? ', SAMPLED' : ''}${r.flags.thresholded ? ', THRESHOLDED' : ''})`);
} catch (e) { console.error(`GA: ${e.code}${e.code === 'INVALID_ARGUMENT' ? ' (more than 9 dimensions with the filter? a wrong name?)' : ''}`); process.exit(2); }
