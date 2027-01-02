import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import worker from './website.mjs';
import {buildSite, minifyCss} from '../scripts/build-site.mjs';
import {renderUpdate} from '../scripts/sync-prices.mjs';

test('serves /index.html directly with 200 OK and preserves query string', async () => {
  let seenUrl = null;
  const env = {
    ASSETS: {
      async fetch(req) {
        seenUrl = req.url;
        return new Response('<!doctype html><title>An Tin Pharma</title>', {
          status: 200,
          headers: {'Content-Type': 'text/html; charset=utf-8'},
        });
      },
    },
  };

  const res = await worker.fetch(new Request('https://antinpharma.vn/index.html?watchdog=12345'), env);
  assert.equal(res.status, 200);
  assert.equal(seenUrl, 'https://antinpharma.vn/?watchdog=12345');
  assert.equal(res.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');
  assert.equal(res.headers.get('X-Content-Type-Options'), 'nosniff');
  assert.equal(res.headers.get('Referrer-Policy'), 'strict-origin-when-cross-origin');
  assert.equal(res.headers.get('X-Frame-Options'), 'DENY');
  assert.match(res.headers.get('Strict-Transport-Security') || '', /max-age=31536000/);
  assert.match(res.headers.get('Content-Security-Policy') || '', /script-src 'self' https:\/\/challenges\.cloudflare\.com/);
  assert.equal(res.headers.get('X-Robots-Tag'), null);
  assert.match(await res.text(), /An Tin Pharma/);
});

test('adds X-Robots-Tag noindex for workers.dev hostnames on /index.html', async () => {
  const env = {
    ASSETS: {
      async fetch() {
        return new Response('<html></html>', {status: 200});
      },
    },
  };

  const res = await worker.fetch(
    new Request('https://antin-website.minhtran123hehe.workers.dev/index.html'),
    env
  );
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('X-Robots-Tag'), 'noindex');
});

test('rejects POST /index.html with 405 and returns 404 for unknown paths', async () => {
  const env = {
    ASSETS: {
      async fetch() {
        throw new Error('ASSETS should not be called');
      },
    },
  };

  const postRes = await worker.fetch(new Request('https://antinpharma.vn/index.html', {method: 'POST'}), env);
  assert.equal(postRes.status, 405);
  assert.equal(postRes.headers.get('Allow'), 'GET, HEAD');

  const notFoundRes = await worker.fetch(new Request('https://antinpharma.vn/does-not-exist'), env);
  assert.equal(notFoundRes.status, 404);
});

test('buildSite copies all public assets and conditionally includes Cloudflare _headers', async () => {
  const tempRoot = await mkdtemp(join(tmpdir(), 'antin-site-test-'));
  try {
    const ghOut = join(tempRoot, 'gh');
    await buildSite({outDir: ghOut, includeCloudflareHeaders: false});
    await access(join(ghOut, 'index.html'));
    await access(join(ghOut, 'privacy.html'));
    await access(join(ghOut, 'terms.html'));
    await access(join(ghOut, 'catalogue.js'));
    await access(join(ghOut, 'chatbot-engine.js'));
    await access(join(ghOut, 'chatbot.js'));
    await access(join(ghOut, 'data', 'catalogue-status.json'));
    await access(join(ghOut, 'images', 'og-share.png'));
    await assert.rejects(() => access(join(ghOut, '_headers')));
    const publicConfigText = await readFile(join(ghOut, 'config.js'), 'utf8');
    assert.doesNotMatch(publicConfigText, /docs\.google\.com|PRICE_FALLBACKS_VND|MISA_STOCK_SHEET_URL/);

    const cfOut = join(tempRoot, 'cf');
    await buildSite({outDir: cfOut, includeCloudflareHeaders: true});
    const headersText = await readFile(join(cfOut, '_headers'), 'utf8');
    assert.match(headersText, /Strict-Transport-Security: max-age=31536000/);
    assert.match(headersText, /X-Content-Type-Options: nosniff/);
    assert.match(headersText, /X-Frame-Options: DENY/);
    assert.match(headersText, /Content-Security-Policy:[\s\S]*script-src 'self' https:\/\/challenges\.cloudflare\.com/);
    assert.doesNotMatch(headersText, /script-src[^;]*unsafe-inline/);
    assert.match(headersText, /Permissions-Policy:/);
    assert.match(headersText, /\/style\.css[\s\S]*Cache-Control: public, max-age=604800/);
    assert.match(headersText, /\/app\.js[\s\S]*Cache-Control: public, max-age=604800/);
    assert.match(headersText, /\/chatbot-engine\.js[\s\S]*Cache-Control: public, max-age=604800/);
    assert.match(headersText, /\/chatbot\.js[\s\S]*Cache-Control: public, max-age=604800/);
    assert.match(headersText, /X-Robots-Tag: noindex/);
    const rawCss = await readFile(join(process.cwd(), 'style.css'), 'utf8');
    const builtCss = await readFile(join(cfOut, 'style.css'), 'utf8');
    assert.ok(builtCss.length < rawCss.length, 'buildSite must minify style.css');
    assert.ok(
      headersText.indexOf('/images/sheet/*') > headersText.indexOf('/images/*'),
      '/images/sheet/* must come after /images/* so immutable cache overrides general image rule'
    );

    const builtCatalogue = await readFile(join(cfOut, 'catalogue.js'), 'utf8');
    const builtIndex = await readFile(join(cfOut, 'index.html'), 'utf8');
    const builtStatus = JSON.parse(await readFile(join(cfOut, 'data', 'catalogue-status.json'), 'utf8'));
    const actualSha = createHash('sha256').update(builtCatalogue).digest('hex');
    assert.equal(actualSha, builtStatus.catalogueSha256);
    assert.ok(builtIndex.includes(`catalogue.js?v=${actualSha.slice(0, 12)}`));
  } finally {
    await rm(tempRoot, {recursive: true, force: true});
  }
});

test('handles HEAD /index.html and returns clean 503 when ASSETS binding throws', async () => {
  const okEnv = {
    ASSETS: {
      async fetch() {
        return new Response('<!doctype html>', {
          status: 200,
          headers: {'Content-Type': 'text/html; charset=utf-8'},
        });
      },
    },
  };
  const headRes = await worker.fetch(new Request('https://antinpharma.vn/index.html', {method: 'HEAD'}), okEnv);
  assert.equal(headRes.status, 200);
  assert.equal(await headRes.text(), '');
  assert.equal(headRes.headers.get('Cache-Control'), 'public, max-age=0, must-revalidate');

  const failingEnv = {
    ASSETS: {
      async fetch() {
        throw new Error('simulated asset timeout');
      },
    },
  };
  const errRes = await worker.fetch(new Request('https://antinpharma.vn/index.html'), failingEnv);
  assert.equal(errRes.status, 503);
  assert.equal(errRes.headers.get('Cache-Control'), 'no-store');
});

test('renderUpdate updates both preload link and deferred catalogue script in index.html', () => {
  const html = [
    '<link rel="preload" href="catalogue.js?v=oldhash12345" as="script">',
    '<script src="catalogue.js?v=oldhash12345" defer></script>',
  ].join('\n');
  const out = renderUpdate('old', html, {
    changes: [{id: '1'}],
    products: [{productId: '1', name: 'Test', visible: true}],
  });
  const expectedVersion = createHash('sha256').update(out.catalogue).digest('hex').slice(0, 12);
  assert.ok(out.html.includes(`<link rel="preload" href="catalogue.js?v=${expectedVersion}" as="script">`));
  assert.ok(out.html.includes(`<script src="catalogue.js?v=${expectedVersion}" defer></script>`));
});

test('minifyCss strips comments and whitespace while preserving strings, calc() and descendant pseudo-classes', () => {
  const input = [
    '/* Header comment */',
    '.card :hover {',
    '  content: "keep /* not a comment */ : ; spaces";',
    '  width: calc(100% - 24px);',
    '  padding: 10px 12px;',
    '}',
    '@media (max-width: 640px) and (min-width: 320px) {',
    '  .box > span { margin: 0; }',
    '}',
  ].join('\n');
  const out = minifyCss(input);
  assert.doesNotMatch(out, /Header comment/);
  assert.ok(out.includes('.card :hover{'));
  assert.ok(out.includes('content:"keep /* not a comment */ : ; spaces"'));
  assert.ok(out.includes('width:calc(100% - 24px)'));
  assert.ok(out.includes('@media (max-width:640px) and (min-width:320px){.box>span{margin:0}}'));
});
