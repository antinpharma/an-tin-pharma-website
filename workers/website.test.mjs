import test from 'node:test';
import assert from 'node:assert/strict';
import {createHash} from 'node:crypto';
import {mkdtemp, readFile, rm, access} from 'node:fs/promises';
import {tmpdir} from 'node:os';
import {join} from 'node:path';
import worker from './website.mjs';
import {buildSite} from '../scripts/build-site.mjs';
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
    await access(join(ghOut, 'catalogue.js'));
    await access(join(ghOut, 'data', 'catalogue-status.json'));
    await access(join(ghOut, 'images', 'og-share.png'));
    await assert.rejects(() => access(join(ghOut, '_headers')));

    const cfOut = join(tempRoot, 'cf');
    await buildSite({outDir: cfOut, includeCloudflareHeaders: true});
    const headersText = await readFile(join(cfOut, '_headers'), 'utf8');
    assert.match(headersText, /X-Content-Type-Options: nosniff/);
    assert.match(headersText, /X-Robots-Tag: noindex/);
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
