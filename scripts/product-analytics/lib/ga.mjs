// Read-only GA4 Data API v1beta client. Never prints tokens, raw errors or response bodies.
// It knows no property and reads no key file: both come from `local.mjs`, which is never in git.
const PAGE = 100_000;

export class GaError extends Error {
  constructor(code, { status = null, retryable = false } = {}) {
    super(code); this.code = code; this.status = status; this.retryable = retryable;
  }
}
const sleep = ms => new Promise(r => setTimeout(r, ms));
// Only a fixed-shape token of Google's status ever survives: no message text.
const word = v => (typeof v === 'string' && /^[A-Za-z_]{1,40}$/.test(v) ? v : 'UNKNOWN');

async function http(url, init) {
  let res;
  try { res = await fetch(url, { ...init, redirect: 'error', signal: AbortSignal.timeout(60_000) }); }
  catch (e) { throw new GaError(e?.name === 'TimeoutError' ? 'TIMEOUT' : 'NETWORK', { retryable: true }); }
  let data = null;
  try { data = await res.json(); } catch { if (res.ok) throw new GaError('BAD_JSON', { status: res.status, retryable: true }); }
  if (!res.ok) {
    const reason = word(typeof data?.error === 'string' ? data.error : data?.error?.status);
    const err = new GaError(reason, { status: res.status, retryable: res.status === 429 ? false : res.status >= 500 });
    // Names of API fields are public schema, so an INVALID_ARGUMENT may name the offending field and nothing else.
    const m = /(?:Field|dimension|metric)s? ([A-Za-z]+(?::[A-Za-z_]+)?)/.exec(String(data?.error?.message ?? ''));
    err.field = m?.[1] ?? null;
    err.incompatible = /incompatible/i.test(String(data?.error?.message ?? ''));
    throw err;
  }
  return data;
}

export class Ga {
  #token = null; #expires = 0;
  stats = { requests: 0, retries: 0, tokensUsed: 0, quota: null, sampled: 0, thresholded: 0, otherRow: 0 };

  #base; #getToken;
  /** `getToken` resolves to {token, expiresIn} with the analytics.readonly scope, or throws an error with a `code` word; its message is dropped. */
  constructor({ property, getToken } = {}) {
    if (!/^\d+$/.test(property ?? '') || typeof getToken !== 'function') throw new GaError('NO_LOCAL_SETUP');
    this.#base = `https://analyticsdata.googleapis.com/v1beta/properties/${property}`; this.#getToken = getToken;
  }

  async #auth() {
    if (this.#token && Date.now() < this.#expires) return this.#token;
    let token, expiresIn;
    try { ({ token, expiresIn } = await this.#getToken()); }
    catch (e) { throw new GaError(word(e?.code), { status: Number.isInteger(e?.status) ? e.status : null, retryable: e?.retryable === true }); }
    this.#token = token;
    this.#expires = Date.now() + ((expiresIn ?? 3600) - 120) * 1000;
    return token;
  }

  async #call(path, body) {
    for (let attempt = 0; ; attempt++) {
      const token = await this.#auth();
      try {
        this.stats.requests++;
        return await http(this.#base + path, {
          method: body ? 'POST' : 'GET',
          headers: { Authorization: `Bearer ${token}`, ...(body ? { 'Content-Type': 'application/json' } : {}) },
          ...(body ? { body: JSON.stringify(body) } : {}),
        });
      } catch (e) {
        if (e instanceof GaError && e.status === 401) this.#token = null;
        if (attempt >= 3 || !(e.retryable || e.status === 401)) throw e;
        this.stats.retries++;
        await sleep(1000 * 2 ** attempt);
      }
    }
  }

  metadata() { return this.#call('/metadata'); }

  /** All pages of a report. Values are untrusted strings; metrics become numbers. */
  async report(body) {
    const rows = []; let meta = {}, total = 0, offset = 0;
    do {
      const r = await this.#call(':runReport', { limit: PAGE, ...body, offset, returnPropertyQuota: true });
      total = r.rowCount ?? 0;
      if (offset === 0) meta = r.metadata ?? {};
      const q = r.propertyQuota;
      if (q) {
        this.stats.tokensUsed += q.tokensPerDay?.consumed ?? 0;
        this.stats.quota = { dayRemaining: q.tokensPerDay?.remaining ?? null, hourRemaining: q.tokensPerHour?.remaining ?? null, thresholdedRemaining: q.potentiallyThresholdedRequestsPerHour?.remaining ?? null };
      }
      for (const row of r.rows ?? []) rows.push({ d: (row.dimensionValues ?? []).map(v => String(v.value ?? '')), m: (row.metricValues ?? []).map(v => Number(v.value)) });
      offset += (r.rows ?? []).length;
      if (!(r.rows ?? []).length) break;
    } while (offset < total && !body.limit);
    const flags = {
      sampled: !!(meta.samplingMetadatas?.length), thresholded: !!meta.subjectToThresholding,
      other: !!meta.dataLossFromOtherRow, timeZone: meta.timeZone ?? null,
      restricted: !!(meta.schemaRestrictionResponse?.activeMetricRestrictions?.length), truncated: !body.limit && rows.length < total,
    };
    if (flags.sampled) this.stats.sampled++;
    if (flags.thresholded) this.stats.thresholded++;
    if (flags.other) this.stats.otherRow++;
    return { rows, flags, rowCount: total };
  }
}
