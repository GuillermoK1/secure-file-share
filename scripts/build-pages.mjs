// Builds one page into dist/pages/<name>: node scripts/build-pages.mjs <owner|client>
import { realpathSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import vue from '@vitejs/plugin-vue';
import { build } from 'vite';
import { checkClientOrigin, checkRecipientName } from './build-values.mjs';

const PAGES = {
  owner: { entry: 'index.html', variable: 'CLIENT_ORIGIN', check: checkClientOrigin },
  client: { entry: 'u.html', variable: 'RECIPIENT_NAME', check: checkRecipientName },
};

function fail(message) {
  console.error(message);
  process.exit(1);
}

const name = process.argv[2];
if (!Object.hasOwn(PAGES, name ?? '')) fail('Use: node scripts/build-pages.mjs <owner|client>');
const { entry, variable, check } = PAGES[name];
let value;
try {
  value = check(process.env[variable]);
} catch (error) {
  fail(`The ${name} page was not built. ${error.message}`);
}

process.env.NODE_ENV = 'production';
// The native path fixes a "c:\" start folder on Windows.
const project = realpathSync.native(fileURLToPath(new URL('..', import.meta.url)));
const root = `${project}/src/pages/${name}`;

await build({
  configFile: false,
  envDir: false,
  root,
  publicDir: `${project}/src/pages/public`,
  plugins: [vue({ features: { optionsAPI: false } })],
  define: { [`__${variable}__`]: JSON.stringify(value) },
  logLevel: 'warn',
  build: {
    outDir: `${project}/dist/pages/${name}`,
    emptyOutDir: true,
    assetsInlineLimit: 0,
    sourcemap: false,
    modulePreload: { polyfill: false },
    rolldownOptions: { input: `${root}/${entry}` },
  },
});
