// Calendar arithmetic on YYYY-MM-DD strings only: a DST change never moves a date.
export const TZ = 'Asia/Jerusalem';
export const today = (now = new Date()) => new Intl.DateTimeFormat('en-CA', { timeZone: TZ, year: 'numeric', month: '2-digit', day: '2-digit' }).format(now);
export const add = (day, n) => { const [y, m, d] = day.split('-').map(Number); return new Date(Date.UTC(y, m - 1, d + n)).toISOString().slice(0, 10); };
export const range = (a, b) => { const out = []; for (let d = a; d <= b; d = add(d, 1)) out.push(d); return out; };
export const compact = d => d.replaceAll('-', '');
export const dashed = s => `${s.slice(0, 4)}-${s.slice(4, 6)}-${s.slice(6, 8)}`;
export const diff = (a, b) => Math.round((Date.parse(a) - Date.parse(b)) / 864e5);
export const monthStart = d => d.slice(0, 7) + '-01';
export const monthEnd = d => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10); };
export const addMonths = (d, n) => { const [y, m] = d.split('-').map(Number); return new Date(Date.UTC(y, m - 1 + n, 1)).toISOString().slice(0, 10); };
export const isDay = s => /^\d{4}-\d{2}-\d{2}$/.test(s) && add(s, 0) === s;
