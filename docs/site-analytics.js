// Shared by the home and install pages. Change this label when the home experience changes.
const siteVersion = 'v2';
const analyticsId = 'G-L1NSQH6FGY';
const adsId = 'AW-1005164906';

function gtag() {
  window.dataLayer?.push(arguments);
}

function track(name, params) {
  // Do not fan out every interaction to the Ads remarketing endpoints.
  gtag('event', name, { ...params, send_to: analyticsId });
}

// GA4 reads campaign attribution from page_location. Never forward the full query or fragment.
function campaignLocation() {
  const page = new URL(location.origin + location.pathname);
  const query = new URLSearchParams(location.search);
  for (const key of [
    'utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'utm_id',
    'gclid', 'gbraid', 'wbraid', 'dclid', 'gad_source', 'gad_campaignid', 'srsltid',
  ]) {
    const value = query.get(key);
    if (value && !value.includes('@')) page.searchParams.set(key, value);
  }
  return page.href;
}

function loadTag(id) {
  const script = document.createElement('script');
  script.async = true;
  script.src = 'https://www.googletagmanager.com/gtag/js?id=' + id;
  document.head.append(script);
  gtag('config', id);
}

function startSiteAnalytics() {
  const query = new URLSearchParams(location.search);
  if (location.origin !== 'https://dev3.h0x91b.com' || navigator.webdriver ||
      query.has('qa') || query.get('streamer') === 'on' || navigator.doNotTrack === '1') return;

  // A trycloudflare referrer is someone's private dev3 tunnel. Hide it before any tag can read it.
  if (/^https?:\/\/([^\/?#]*\.)?trycloudflare\.com\.?([:\/?#]|$)/i.test(document.referrer)) {
    Object.defineProperty(document, 'referrer', { configurable: true, get: () => '' });
  }

  const thanks = location.pathname === '/thanks/' || location.pathname === '/thanks/index.html';
  const os = query.get('os');
  const install = thanks && query.get('from') === 'app' && ['macos', 'windows', 'linux'].includes(os);
  // Consume the launch parameters before any tag reads the URL. Refresh and Back are not installs.
  if (thanks) {
    try { history.replaceState(null, '', location.pathname); } catch { return; }
  }

  window.dataLayer = window.dataLayer || [];
  gtag('js', new Date());
  gtag('set', {
    site_version: siteVersion,
    page_location: campaignLocation(),
    page_referrer: document.referrer ? new URL(document.referrer).origin : '',
  });
  loadTag(analyticsId);
  if (!thanks) loadTag(adsId);
  if (install) track('install_thanks_view', { install_os: os });
}

startSiteAnalytics();
