// Static website entrypoint for An Tin Pharma on Cloudflare Workers.
// Only invoked for /index.html (via run_worker_first) or missing asset paths;
// all other static files are served directly from Cloudflare's Static Assets CDN.

export default {
  async fetch(request, env) {
    const url = new URL(request.url);

    if (url.pathname === '/index.html') {
      if (request.method !== 'GET' && request.method !== 'HEAD') {
        return new Response('Method Not Allowed', {
          status: 405,
          headers: {
            Allow: 'GET, HEAD',
            'X-Content-Type-Options': 'nosniff',
          },
        });
      }

      // Serve /index.html directly with 200 OK instead of auto-trailing-slash 307 redirect,
      // keeping compatibility with watchdog checks that use redirect: "manual".
      const rootUrl = new URL(url.toString());
      rootUrl.pathname = '/';
      const assetResponse = await env.ASSETS.fetch(new Request(rootUrl.toString(), request));
      const headers = new Headers(assetResponse.headers);
      headers.set('Cache-Control', 'public, max-age=0, must-revalidate');
      headers.set('X-Content-Type-Options', 'nosniff');
      headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
      if (url.hostname.endsWith('.workers.dev')) {
        headers.set('X-Robots-Tag', 'noindex');
      }
      return new Response(assetResponse.body, {
        status: assetResponse.status,
        statusText: assetResponse.statusText,
        headers,
      });
    }

    return new Response('Not Found', {
      status: 404,
      headers: {
        'Content-Type': 'text/plain; charset=utf-8',
        'X-Content-Type-Options': 'nosniff',
      },
    });
  },
};
