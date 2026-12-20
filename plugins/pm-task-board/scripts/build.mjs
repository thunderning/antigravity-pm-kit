import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import * as esbuild from 'esbuild';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const distDir = join(root, 'dist');
mkdirSync(distDir, { recursive: true });

// 1. Bundle UI JS (inlines @modelcontextprotocol/ext-apps and zod)
const uiBundle = await esbuild.build({
  entryPoints: [join(root, 'src', 'ui', 'app.js')],
  bundle: true,
  format: 'esm',
  target: ['es2022'],
  minify: true,
  write: false,
});

const jsCode = uiBundle.outputFiles[0].text;
const cssCode = readFileSync(join(root, 'src', 'ui', 'styles.css'), 'utf8');
const htmlTemplate = readFileSync(join(root, 'src', 'ui', 'index.html'), 'utf8');

const safeJs = jsCode.replace(/<\/script>/gi, '<\\/script>');
const safeCss = cssCode.replace(/<\/style>/gi, '<\\/style>');
const finalHtml = htmlTemplate
  .replace('/*__INLINE_CSS__*/', () => safeCss)
  .replace('/*__INLINE_JS__*/', () => safeJs);

writeFileSync(join(distDir, 'app.html'), finalHtml, 'utf8');

// 2. Bundle MCP server ESM entry (keep node_modules external for clean Node ESM resolution)
await esbuild.build({
  entryPoints: [join(root, 'src', 'server.mjs')],
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: ['node20'],
  packages: 'external',
  outfile: join(distDir, 'server.mjs'),
});

const htmlKb = (Buffer.byteLength(finalHtml, 'utf8') / 1024).toFixed(1);
console.log(`Built dist/app.html (${htmlKb} KB) and dist/server.mjs`);
