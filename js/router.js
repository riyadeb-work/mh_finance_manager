/**
 * Simple hash-based router for MH Wallet v2.
 * Supports relative static hosting (GitHub Pages / Firebase Hosting subfolders).
 */

export function parseHash(rawHash = window.location.hash) {
  const cleaned = (rawHash || '#home').replace(/^#\/?/, '');
  const [pathPart, queryPart = ''] = cleaned.split('?');
  const segments = pathPart.split('/').filter(Boolean);
  const route = segments[0] || 'home';
  const param = segments[1] ? decodeURIComponent(segments[1]) : null;
  const query = new URLSearchParams(queryPart);
  return { route, param, query, raw: cleaned };
}

export function navigate(hash) {
  const target = hash.startsWith('#') ? hash : `#${hash}`;
  if (window.location.hash === target) {
    window.dispatchEvent(new HashChangeEvent('hashchange'));
  } else {
    window.location.hash = target;
  }
}

export function createRouter(onRoute) {
  const handle = () => {
    onRoute(parseHash(window.location.hash));
  };
  window.addEventListener('hashchange', handle);
  return {
    start() {
      if (!window.location.hash) {
        window.location.hash = '#home';
      } else {
        handle();
      }
    },
    destroy() {
      window.removeEventListener('hashchange', handle);
    },
  };
}
