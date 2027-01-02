// One document model, two outputs: Markdown and a self-contained HTML page (inline SVG, no scripts, no network).
export const esc = s => String(s).replace(/[&<>"'`]/g, c => `&#${c.charCodeAt(0)};`);
const mdCell = s => String(s).replace(/[\r\n]+/g, ' ').replace(/[\\|<>`*_[\]]/g, c => '\\' + c);
const C = ['#2f6fed', '#e0731d', '#1b9e77', '#a24fc4', '#c43d5b', '#7a8594'];
const nice = m => { if (m <= 0) return 1; const p = 10 ** Math.floor(Math.log10(m)); return [1, 2, 2.5, 5, 10].map(k => k * p).find(v => v >= m); };
const num = v => (Math.abs(v) >= 1000 ? Math.round(v).toLocaleString('ru-RU') : String(Math.round(v * 10) / 10).replace('.', ','));

/** series: [{name, values:(number|null)[]}]; null is a gap, never a zero. */
function chart({ type = 'line', title, labels, series, unit = '', marks = [], note }) {
  const W = 900, H = 280, L = 52, R = 14, T = 18, B = 42, w = W - L - R, h = H - T - B;
  const top = nice(Math.max(0, ...series.flatMap(s => s.values.filter(v => v != null)))), y = v => T + h - v / top * h;
  const n = labels.length, x = i => type === 'bar' ? L + (i + .5) * w / n : L + (n === 1 ? w / 2 : i * w / (n - 1));
  let g = '';
  for (let i = 0; i <= 4; i++) g += `<line class="grid" x1="${L}" x2="${W - R}" y1="${y(top * i / 4)}" y2="${y(top * i / 4)}"/><text x="${L - 7}" y="${y(top * i / 4) + 4}" text-anchor="end">${num(top * i / 4)}${unit}</text>`;
  const step = Math.max(1, Math.ceil(n / 12));
  labels.forEach((l, i) => { if (i % step === 0) g += `<text x="${x(i)}" y="${H - B + 18}" text-anchor="middle">${esc(l)}</text>`; });
  for (const m of marks) { const i = labels.indexOf(m.at); if (i >= 0) g += `<line class="mark" x1="${x(i)}" x2="${x(i)}" y1="${T}" y2="${T + h}"/><text x="${x(i) - 4}" y="${T + 10}" text-anchor="end">${esc(m.text)}</text>`; }
  series.forEach((s, k) => {
    const c = C[k % C.length];
    if (type === 'bar') { const bw = Math.min(46, w / n * .76 / series.length); s.values.forEach((v, i) => { if (v == null) return; const X = x(i) + (k - series.length / 2) * bw; g += `<rect x="${X}" y="${y(v)}" width="${bw - 2}" height="${Math.max(0, T + h - y(v))}" rx="2" fill="${c}"><title>${esc(labels[i])}, ${esc(s.name)}: ${num(v)}${unit}</title></rect>`; if (n * series.length <= 20) g += `<text x="${X + bw / 2 - 1}" y="${y(v) - 4}" text-anchor="middle">${num(v)}</text>`; }); return; }
    let d = '', pen = false; s.values.forEach((v, i) => { if (v == null) { pen = false; return; } d += `${pen ? 'L' : 'M'}${x(i).toFixed(1)} ${y(v).toFixed(1)}`; pen = true; if (n <= 45) g += `<circle cx="${x(i)}" cy="${y(v)}" r="3" fill="${c}"><title>${esc(labels[i])}, ${esc(s.name)}: ${num(v)}${unit}</title></circle>`; });
    g += `<path d="${d}" fill="none" stroke="${c}" stroke-width="2"/>`;
  });
  const legend = series.length > 1 ? `<div class="legend">${series.map((s, k) => `<span><i class="c${k % C.length}"></i>${esc(s.name)}</span>`).join('')}</div>` : '';
  return `<figure><figcaption>${esc(title)}</figcaption>${legend}<svg viewBox="0 0 ${W} ${H}" role="img" aria-label="${esc(title)}">${g}</svg>${note ? `<p class="note">${esc(note)}</p>` : ''}</figure>`;
}

const bold = s => esc(s).replace(/&#42;&#42;(.+?)&#42;&#42;/g, '<b>$1</b>').replace(/\*\*(.+?)\*\*/g, '<b>$1</b>');
export function toHtml(doc) {
  const body = doc.blocks.map(b => b.h ? `<h2>${esc(b.h)}</h2>` : b.h3 ? `<h3>${esc(b.h3)}</h3>` : b.p ? `<p class="${b.note ? 'note' : ''}">${bold(b.p)}</p>`
    : b.list ? `<ul>${b.list.map(x => `<li>${bold(x)}</li>`).join('')}</ul>` : b.tiles ? `<div class="tiles">${b.tiles.map(t => `<div><small>${esc(t.label)}</small><strong>${esc(t.value)}</strong><span>${esc(t.sub ?? '')}</span></div>`).join('')}</div>`
    : b.table ? `<div class="scroll"><table><thead><tr>${b.table.head.map(x => `<th>${esc(x)}</th>`).join('')}</tr></thead><tbody>${b.table.rows.map(r => `<tr>${r.map((x, i) => `<td${i ? ' class="n"' : ''}>${esc(x)}</td>`).join('')}</tr>`).join('')}</tbody></table></div>`
    : b.chart ? chart(b.chart) : '').join('\n');
  return `<!doctype html><html lang="ru"><head><meta charset="utf-8"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'"><meta name="viewport" content="width=device-width,initial-scale=1"><meta name="referrer" content="no-referrer"><title>${esc(doc.title)}</title><style>
:root{color-scheme:light dark;--bg:#f6f7f9;--fg:#1b2230;--mut:#5b6678;--card:#fff;--line:#dde2ea}@media(prefers-color-scheme:dark){:root{--bg:#12151b;--fg:#e6e9ef;--mut:#9aa5b5;--card:#1a1f28;--line:#2c3440}}
body{margin:0;background:var(--bg);color:var(--fg);font:15px/1.55 system-ui,sans-serif}main{max-width:1040px;margin:auto;padding:28px 20px 60px}h1{font-size:28px;margin:0 0 6px}h2{font-size:21px;margin:42px 0 12px;padding-top:18px;border-top:1px solid var(--line)}h3{font-size:16px;margin:24px 0 8px}
.note{color:var(--mut);font-size:13px}.tiles{display:grid;grid-template-columns:repeat(auto-fit,minmax(190px,1fr));gap:12px;margin:16px 0}.tiles div{background:var(--card);border:1px solid var(--line);border-radius:10px;padding:13px 15px;display:flex;flex-direction:column}.tiles strong{font-size:26px;font-variant-numeric:tabular-nums}.tiles small,.tiles span{color:var(--mut);font-size:13px}
.scroll{overflow-x:auto;background:var(--card);border:1px solid var(--line);border-radius:10px;margin:12px 0}table{border-collapse:collapse;width:100%;font-size:14px}th,td{padding:7px 12px;text-align:left;border-bottom:1px solid var(--line)}tr:last-child td{border:0}th{color:var(--mut);font-weight:600}th:not(:first-child),.n{text-align:right;font-variant-numeric:tabular-nums}
figure{background:var(--card);border:1px solid var(--line);border-radius:10px;margin:14px 0;padding:14px}figcaption{font-weight:600;margin-bottom:6px}svg{width:100%;height:auto;display:block}svg text{fill:var(--mut);font-size:11.5px;font-family:system-ui,sans-serif}.grid{stroke:var(--line)}.mark{stroke:var(--mut);stroke-dasharray:4 4}.legend{display:flex;flex-wrap:wrap;gap:14px;font-size:13px;color:var(--mut)}.legend i{display:inline-block;width:11px;height:11px;border-radius:3px;margin-right:6px}${C.map((c, i) => `.c${i}{background:${c}}`).join('')}
</style></head><body><main><h1>${esc(doc.title)}</h1><p class="note">${esc(doc.subtitle)}</p>${body}</main></body></html>`;
}
export function toMarkdown(doc) {
  const out = [`# ${doc.title}`, doc.subtitle];
  for (const b of doc.blocks) {
    if (b.h) out.push(`## ${b.h}`); else if (b.h3) out.push(`### ${b.h3}`); else if (b.p) out.push(b.p); else if (b.list) out.push(b.list.map(x => `- ${x}`).join('\n'));
    else if (b.tiles) out.push(b.tiles.map(t => `- **${t.label}:** ${t.value}${t.sub ? ` (${t.sub})` : ''}`).join('\n'));
    else if (b.table) out.push([b.table.head, b.table.head.map((_, i) => i ? '---:' : '---'), ...b.table.rows].map((r, i) => `| ${r.map(x => i === 1 ? x : mdCell(x)).join(' | ')} |`).join('\n'));
    else if (b.chart) out.push(`_dashboard.html: ${b.chart.title}_`);
  }
  return out.join('\n\n') + '\n';
}
