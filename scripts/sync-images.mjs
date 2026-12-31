import { readFile, writeFile, mkdir, access, rename, unlink } from 'node:fs/promises';
import { resolve } from 'node:path';
import { createHash, randomBytes } from 'node:crypto';
import sharp from 'sharp';

export function imageSources(values) {
  const headers = values[1].map(h => String(h).normalize('NFC').trim().toLowerCase());
  const column = headers.findIndex(h => ['link ảnh url', 'ảnh', 'image_url'].includes(h));
  const sources = new Map();
  if (column < 0) return sources;
  for (const row of values.slice(2)) {
    if (row[headers.indexOf('sales_region_code')] !== 'MIENNAM') continue;
    const id = String(row[headers.indexOf('product_id')]);
    const url = String(row[column] || '').trim();
    if (!url) continue;
    if (sources.has(id) && sources.get(id) !== url) throw new Error(`Conflicting image URLs for product ${id}`);
    sources.set(id, url);
  }
  return sources;
}

export function imageExtension(bytes) {
  if (bytes.subarray(0, 3).equals(Buffer.from([255,216,255]))) return 'jpg';
  if (bytes.subarray(0, 8).equals(Buffer.from([137,80,78,71,13,10,26,10]))) return 'png';
  if (/^GIF8[79]a$/.test(bytes.subarray(0, 6).toString())) return 'gif';
  if (bytes.subarray(0, 4).toString() === 'RIFF' && bytes.subarray(8, 12).toString() === 'WEBP') return 'webp';
  if (bytes.subarray(4, 8).toString() === 'ftyp' && ['avif','avis'].includes(bytes.subarray(8, 12).toString())) return 'avif';
  throw new Error('Response is not a supported raster image');
}

export async function syncImages(root, products, values, fetchImpl = fetch) {
  const sources = imageSources(values);
  const directory = resolve(root, 'images/sheet');
  await mkdir(directory, {recursive:true});
  const manifestPath = resolve(directory, 'manifest.json');
  let manifest = {};
  try { manifest = JSON.parse(await readFile(manifestPath, 'utf8')); } catch (error) { if (error.code !== 'ENOENT') throw error; }
  const updated = products.map(p => ({...p}));
  const failures = [];
  let downloaded = 0;
  let manifestChanged = false;
  const jobs = updated.filter(p => sources.has(String(p.productId)));
  const imagePath = value => /^images\/sheet\/[a-f0-9]{32}\.(jpg|png|webp|gif|avif)$/.test(value || '');
  const writtenFiles = new Set();
  const pendingWrites = new Map();
  async function writeContentAddressed(relPath, bytes) {
    if (writtenFiles.has(relPath)) return;
    if (pendingWrites.has(relPath)) return pendingWrites.get(relPath);
    const fullPath = resolve(root, relPath);
    const tmpPath = `${fullPath}.${randomBytes(8).toString('hex')}.tmp`;
    const task = (async () => {
      try {
        await writeFile(tmpPath, bytes);
        await rename(tmpPath, fullPath);
        writtenFiles.add(relPath);
      } catch (error) {
        await unlink(tmpPath).catch(() => {});
        throw error;
      } finally {
        pendingWrites.delete(relPath);
      }
    })();
    pendingWrites.set(relPath, task);
    return task;
  }
  async function saveVariant(input, size) {
    const bytes = await sharp(input, {limitInputPixels:40000000}).rotate()
      .resize(size,size,{fit:'inside',withoutEnlargement:true}).webp({quality:82}).toBuffer();
    const path = `images/sheet/${createHash('sha256').update(bytes).digest('hex').slice(0,32)}.webp`;
    await writeContentAddressed(path, bytes);
    return path;
  }
  async function withThumbnails(entry, sourceBytes = null) {
    if(entry.thumbnails===1 && imagePath(entry.imageThumb) && imagePath(entry.imageRetina)) {
      try { await Promise.all([entry.imageThumb,entry.imageRetina].map(path=>access(resolve(root,path)))); return entry; } catch {}
    }
    const input = sourceBytes ?? await readFile(resolve(root,entry.image));
    const [imageThumb,imageRetina] = await Promise.all([saveVariant(input,320),saveVariant(input,640)]);
    manifestChanged = true;
    return {...entry,imageThumb,imageRetina,thumbnails:1};
  }
  function applyImage(product,entry) {
    Object.assign(product,{image:entry.image,imageThumb:entry.imageThumb,imageRetina:entry.imageRetina});
  }
  async function saveImage(id, source, input) {
    imageExtension(input);
    const bytes = await sharp(input, {limitInputPixels:40000000}).rotate().resize(1000,1000,{fit:'inside',withoutEnlargement:true}).webp({quality:85}).toBuffer();
    const hash = createHash('sha256').update(bytes).digest('hex').slice(0,32);
    const image = `images/sheet/${hash}.webp`;
    await writeContentAddressed(image, bytes);
    const entry = await withThumbnails({source,image,optimized:1}, bytes);
    manifest[id] = entry; downloaded++; manifestChanged = true;
    return entry;
  }
  async function worker() {
    while (jobs.length) {
      const product = jobs.shift();
      const id = String(product.productId);
      const source = sources.get(id);
      try {
        const url = new URL(source);
        // Product-image CDN supplied in the backup or trusted Seller Center media storage; no arbitrary hosts.
        const allowedThuocsi = url.hostname === 'cdn-gcs.thuocsi.vn';
        const allowedSellerMedia = (url.hostname === 'antin-orders.minhtran123hehe.workers.dev' || url.hostname === 'api.antinpharma.vn')
          && /^\/media\/[a-f0-9]{24}\.(?:webp|jpg|png|gif|avif)$/.test(url.pathname);
        if (url.protocol !== 'https:' || (!allowedThuocsi && !allowedSellerMedia) || url.username || url.password || url.port) throw new Error('Unsupported image host');
        const cached = manifest[id];
        if (cached?.source === source && imagePath(cached.image)) {
          try {
            await access(resolve(root, cached.image));
            const entry = cached.optimized === 1 ? await withThumbnails(cached) : await saveImage(id, source, await readFile(resolve(root,cached.image)));
            manifest[id] = entry; applyImage(product,entry);
            continue;
          } catch {}
        }
        const response = await fetchImpl(url, {signal:AbortSignal.timeout(30000), redirect:'error'});
        if (!response.ok) throw new Error(`HTTP ${response.status}`);
        const limit = 10 * 1024 * 1024;
        if (Number(response.headers.get('content-length')) > limit) throw new Error('Image exceeds 10 MB');
        const chunks = []; let size = 0;
        for await (const chunk of response.body) { size += chunk.length; if (size > limit) throw new Error('Image exceeds 10 MB'); chunks.push(chunk); }
        applyImage(product,await saveImage(id,source,Buffer.concat(chunks)));
      } catch(error) { failures.push({productId:id, reason:error.message}); }
    }
  }
  await Promise.all(Array.from({length:6}, worker));
  if (manifestChanged) await writeFile(manifestPath, JSON.stringify(manifest,null,2)+'\n');
  return {products:updated,downloaded,failures};
}
