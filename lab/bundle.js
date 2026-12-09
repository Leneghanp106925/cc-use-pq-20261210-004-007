import { rollup } from 'rollup';
import { brotliCompressSync } from 'node:zlib';
import { readFile, writeFile, copyFile } from 'node:fs/promises';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve, relative } from 'node:path';

const root = fileURLToPath(new URL('../', import.meta.url));

export async function build(directory, mode) {
  if (!['single', 'split'].includes(mode)) throw new RangeError('无效构建方式');
  const bundle = await rollup({ input: resolve(root, 'field/main.js') });
  try {
    const { output } = await bundle.write({
      dir: directory, format: 'es', inlineDynamicImports: mode === 'single',
      entryFileNames: 'assets/[name]-[hash].js', chunkFileNames: 'assets/[name]-[hash].js',
    });
    const manifest = { mode, chunks: output.filter(chunk => chunk.type === 'chunk').map(chunk => ({
      path: '/' + chunk.fileName, entry: chunk.isEntry, bytes: Buffer.byteLength(chunk.code),
      brotli: brotliCompressSync(chunk.code).byteLength, dynamic: chunk.dynamicImports,
      sources: Object.keys(chunk.modules).map(name => relative(root, name)).sort(),
    })) };
    const template = await readFile(resolve(root, 'field/index.html'), 'utf-8');
    const entry = manifest.chunks.find(chunk => chunk.entry);
    await writeFile(resolve(directory, 'index.html'), template.replace('__ENTRY__', entry.path));
    await copyFile(resolve(root, 'field/field.css'), resolve(directory, 'field.css'));
    await writeFile(resolve(directory, 'manifest.json'), JSON.stringify(manifest, null, 2));
    return manifest;
  } finally {
    await bundle.close();
  }
}

if (process.argv[1] && pathToFileURL(resolve(process.argv[1])).href === import.meta.url) {
  for (const name of ['split', 'single']) {
    console.log(JSON.stringify(await build(resolve('build', name), name), null, 2));
  }
}
