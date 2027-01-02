import {cp, mkdir, readFile, rm, access, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const LF_NORMALIZED_FILES = new Set(['catalogue.js', 'index.html', 'privacy.html', 'terms.html']);
const MINIFIED_CSS_FILES = new Set(['style.css']);

export function minifyCss(css) {
  // Single-pass token-preserving CSS minifier: strips comments and safe whitespace
  // without altering quoted strings, calc() operators, or descendant pseudo-selectors.
  let out = '';
  let i = 0;
  let inString = '';
  let parenDepth = 0;
  let braceDepth = 0;
  while (i < css.length) {
    const ch = css[i];
    if (inString) {
      out += ch;
      if (ch === '\\' && i + 1 < css.length) {
        out += css[++i];
      } else if (ch === inString) {
        inString = '';
      }
      i++;
      continue;
    }
    if (ch === '"' || ch === "'") {
      inString = ch;
      out += ch;
      i++;
      continue;
    }
    if (ch === '/' && css[i + 1] === '*') {
      const end = css.indexOf('*/', i + 2);
      if (end === -1) break;
      i = end + 2;
      continue;
    }
    if (ch === '(') {
      parenDepth++;
      out += ch;
      i++;
      continue;
    }
    if (ch === ')') {
      if (parenDepth > 0) parenDepth--;
      out += ch;
      i++;
      continue;
    }
    if (ch === '{') {
      braceDepth++;
      while (out.endsWith(' ')) out = out.slice(0, -1);
      out += '{';
      i++;
      continue;
    }
    if (ch === '}') {
      if (braceDepth > 0) braceDepth--;
      while (out.endsWith(' ')) out = out.slice(0, -1);
      if (out.endsWith(';')) out = out.slice(0, -1);
      out += '}';
      i++;
      continue;
    }
    if (/\s/.test(ch)) {
      while (i + 1 < css.length && /\s/.test(css[i + 1])) i++;
      const prev = out[out.length - 1] || '';
      const next = css[i + 1] || '';
      const dropAround =
        !prev || !next ||
        '{};,>~'.includes(prev) ||
        '{};,>~'.includes(next) ||
        (prev === ':' && (braceDepth > 0 || parenDepth > 0)) ||
        (next === ':' && braceDepth > 0 && parenDepth === 0);
      if (!dropAround) out += ' ';
      i++;
      continue;
    }
    out += ch;
    i++;
  }
  return out.trim() + '\n';
}

export const PUBLIC_FILES = [
  'index.html',
  'privacy.html',
  'terms.html',
  'app.js',
  'accounts.js',
  'customer-tools.js',
  'chatbot-engine.js',
  'chatbot.js',
  'config.js',
  'catalogue.js',
  'product-groups.js',
  'product-departments.js',
  'style.css',
  'logo.svg',
  '.nojekyll',
  'CNAME',
  'robots.txt',
  'sitemap.xml',
];

export const PUBLIC_DIRS = ['images', 'data'];

export async function buildSite({
  rootDir = process.cwd(),
  outDir = resolve(rootDir, '_site'),
  includeCloudflareHeaders = false,
} = {}) {
  await rm(outDir, {recursive: true, force: true});
  await mkdir(outDir, {recursive: true});

  for (const file of PUBLIC_FILES) {
    const src = join(rootDir, file);
    await access(src);
    if (LF_NORMALIZED_FILES.has(file)) {
      const content = (await readFile(src, 'utf8')).replace(/\r\n/g, '\n');
      await writeFile(join(outDir, file), content, 'utf8');
    } else if (MINIFIED_CSS_FILES.has(file)) {
      const content = minifyCss(await readFile(src, 'utf8'));
      await writeFile(join(outDir, file), content, 'utf8');
    } else {
      await cp(src, join(outDir, file));
    }
  }

  for (const dir of PUBLIC_DIRS) {
    const src = join(rootDir, dir);
    await access(src);
    await cp(src, join(outDir, dir), {recursive: true});
  }

  const statusPath = join(outDir, 'data', 'catalogue-status.json');
  const statusContent = (await readFile(statusPath, 'utf8')).replace(/\r\n/g, '\n');
  await writeFile(statusPath, statusContent, 'utf8');

  if (includeCloudflareHeaders) {
    const headersSrc = join(rootDir, 'workers', 'website-headers');
    await access(headersSrc);
    await cp(headersSrc, join(outDir, '_headers'));
  }

  return {outDir, files: PUBLIC_FILES.length, dirs: PUBLIC_DIRS.length, includeCloudflareHeaders};
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const includeCloudflareHeaders = process.argv.includes('--cloudflare');
  buildSite({includeCloudflareHeaders})
    .then(info => {
      console.log(
        `Built static site in ${info.outDir} (${info.files} root files, ${info.dirs} directories${
          info.includeCloudflareHeaders ? ', with Cloudflare _headers' : ''
        }).`
      );
    })
    .catch(error => {
      console.error(error?.message || error);
      process.exitCode = 1;
    });
}
