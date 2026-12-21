// Static website entrypoint for An Tin Pharma on Cloudflare Workers.
// Only invoked for /index.html (via run_worker_first) or missing asset paths;
// all other static files are served directly from Cloudflare's Static Assets CDN.

export const WEBSITE_CSP =
  "default-src 'self'; script-src 'self' https://challenges.cloudflare.com; style-src 'self' 'unsafe-inline' https://fonts.googleapis.com; font-src 'self' https://fonts.gstatic.com; img-src 'self' https: data:; connect-src 'self' https://api.antinpharma.vn https://challenges.cloudflare.com; frame-src https://challenges.cloudflare.com; object-src 'none'; base-uri 'self'; form-action 'self'; frame-ancestors 'none'; upgrade-insecure-requests";

export const WEBSITE_SECURITY_HEADERS = {
  'Strict-Transport-Security': 'max-age=31536000; includeSubDomains',
  'X-Content-Type-Options': 'nosniff',
  'Referrer-Policy': 'strict-origin-when-cross-origin',
  'X-Frame-Options': 'DENY',
  'Permissions-Policy': 'camera=(), microphone=(), geolocation=(), payment=(), usb=()',
  'Content-Security-Policy': WEBSITE_CSP,
};

function applySecurityHeaders(headers, url) {
  for (const [key, value] of Object.entries(WEBSITE_SECURITY_HEADERS)) {
    headers.set(key, value);
  }
  if (url.hostname.endsWith('.workers.dev')) {
    headers.set('X-Robots-Tag', 'noindex');
  }
  return headers;
}

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/index.html') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        const headers = applySecurityHeaders(new Headers({Allow: 'GET, HEAD'}), url);
        return new Response('Method Not Allowed', {status: 405, headers});
      }

      try {
        // Serve /index.html directly with 200 OK instead of auto-trailing-slash 307 redirect,
        // keeping compatibility with watchdog checks that use redirect: "manual".
        const rootUrl = new URL(url.toString());
        rootUrl.pathname = '/';
        const assetResponse = await env.ASSETS.fetch(new Request(rootUrl.toString(), request));
        const headers = applySecurityHeaders(new Headers(assetResponse.headers), url);
        headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
        return new Response(request.method === 'HEAD' ? null : assetResponse.body, {
          status: assetResponse.status,
          statusText: assetResponse.statusText,
          headers,
        });
      } catch (error) {
        console.error(JSON.stringify({
          event: 'website_index_asset_error',
          path: url.pathname,
          message: String(error?.message || error).slice(0, 200),
        }));
        const headers = applySecurityHeaders(
          new Headers({
            'Content-Type': 'text/plain; charset=utf-8',
            'Cache-Control': 'no-store',
          }),
          url
        );
        return new Response('Service Temporarily Unavailable', {status: 503, headers});
      }
    }

    const headers = applySecurityHeaders(
      new Headers({'Content-Type': 'text/plain; charset=utf-8'}),
      url
    );
    return new Response('Not Found', {status: 404, headers});
  },
};
