import {cp, mkdir, readFile, rm, access, writeFile} from 'node:fs/promises';
import {resolve, join} from 'node:path';
import {pathToFileURL} from 'node:url';

const LF_NORMALIZED_FILES = new Set(['catalogue.js', 'index.html']);

export const PUBLIC_FILES = [
  'index.html',
  'app.js',
  'accounts.js',
  'customer-tools.js',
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
