// Builds the GitHub Pages demo in docs/ from the real app in frontend/index.html.
//   cd demo && npm install && npm run build      (needs Python 3 on the PATH)
// The app itself is untouched: this precompiles the JSX and Tailwind classes, bundles React
// and the fonts, and puts backend.js in front as a stand-in for the Python server.
import { execFileSync } from 'node:child_process';
import { copyFileSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { transformSync } from 'esbuild';

const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(root, 'docs');
const require = createRequire(import.meta.url);
const grab = (text, pattern, what) => {
  const m = text.match(pattern);
  if (!m) throw new Error(`Could not find ${what} in frontend/index.html`);
  return m[1];
};

const source = readFileSync(join(root, 'frontend/index.html'), 'utf8');
const jsx = grab(source, /<script type="text\/babel"[^>]*>([\s\S]*?)<\/script>/, 'the app script');
const onlyInDemo = jsx.replace('· saved in SQLite', '· saved in this browser');
if (onlyInDemo === jsx) throw new Error('The footer text changed in frontend/index.html');
const css = [...source.matchAll(/<style>([\s\S]*?)<\/style>/g)].map((m) => m[1]).join('\n');
const theme = grab(source, /tailwind\.config = (\{[\s\S]*?\n {2}\});/, 'the Tailwind config');

// Food dictionary, straight from the Python module.
const words = execFileSync('python3', ['-c', `
import json
from backend import receipts as r
print(json.dumps({
    "foods": [{"name": f.name, "category": f.category, "days": f.shelf_days, "keys": f.keys} for f in r.FOODS],
    "skip": r.SKIP_KEYWORDS, "skipWords": r.SKIP_WORDS, "end": r.END_KEYWORDS,
    "longLifeDrinks": r.LONG_LIFE_DRINKS}))
`], { cwd: root, encoding: 'utf8' }).trim();

rmSync(join(out, 'app'), { recursive: true, force: true });
mkdirSync(join(out, 'app'), { recursive: true });

const umd = (name) => readFileSync(join(dirname(require.resolve(`${name}/package.json`)), 'umd', `${name}.production.min.js`), 'utf8');
const compile = (code, loader) => transformSync(code, { loader, minify: true, target: 'es2020' }).code;
writeFileSync(join(out, 'app/app.js'), [
  umd('react'), umd('react-dom'),
  compile(readFileSync(join(here, 'backend.js'), 'utf8').replace('= RECEIPT_WORDS;', () => `= ${words};`), 'js'),
  compile(`(() => {${onlyInDemo}\n})();`, 'jsx'),
].join('\n'));

// Fonts, latin subset only.
const fonts = [
  ['Baloo 2', '@fontsource-variable/baloo-2/files/baloo-2-latin-wght-normal.woff2', '400 800'],
  ['Fredoka', '@fontsource-variable/fredoka/files/fredoka-latin-wght-normal.woff2', '300 700'],
  ['Nunito Sans', '@fontsource-variable/nunito-sans/files/nunito-sans-latin-wght-normal.woff2', '200 1000'],
  ...[400, 500, 600].map((w) => ['IBM Plex Mono', `@fontsource/ibm-plex-mono/files/ibm-plex-mono-latin-${w}-normal.woff2`, w]),
].map(([family, file, weight]) => {
  const name = file.split('/').pop();
  copyFileSync(join(here, 'node_modules', file), join(out, 'app', name));
  return `@font-face{font-family:'${family}';font-weight:${weight};font-display:swap;src:url(${name}) format('woff2')}`;
}).join('\n');

// Tailwind first, then the app's own styles, in the same order as the page.
writeFileSync(join(here, '.tailwind.cjs'), `module.exports = { ...(${theme}), content: [${JSON.stringify(join(root, 'frontend/index.html'))}] };`);
writeFileSync(join(here, '.tailwind.css'), '@tailwind base;\n@tailwind components;\n@tailwind utilities;\n');
const tailwind = execFileSync(join(here, 'node_modules/.bin/tailwindcss'), ['-c', '.tailwind.cjs', '-i', '.tailwind.css'], { cwd: here, encoding: 'utf8', stdio: ['ignore', 'pipe', 'ignore'] });
rmSync(join(here, '.tailwind.cjs')); rmSync(join(here, '.tailwind.css'));
const demoCss = readFileSync(join(here, 'demo.css'), 'utf8');
writeFileSync(join(out, 'app/app.css'), fonts + '\n' + compile([tailwind, css, demoCss].join('\n'), 'css'));

copyFileSync(join(here, 'index.html'), join(out, 'index.html'));
writeFileSync(join(out, '.nojekyll'), '');
console.log('Built docs/');
