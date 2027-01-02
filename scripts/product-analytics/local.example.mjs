// Copy to `local.mjs` in the private folder. Never commit the copy: it names the property and can read keys.
// It imports nothing from the repository, so its access code changes only by hand.
export const property = '000000000';
export const streams = { site: '1', app: '2' };
/** The country most of the base comes from; the report shows the others apart. */
export const homeCountry = null;
/** Totals checked by hand once: { start, end, users: { home, download, open, task, agent } }. */
export const controls = null;
/** An access token with the analytics.readonly scope and nothing else. Fail with an error that has a `code` word. */
export async function getToken() { throw Object.assign(new Error(), { code: 'LOGIN_REQUIRED' }); }
