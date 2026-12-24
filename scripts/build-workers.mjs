// A dry run only bundles. Nothing is sent to Cloudflare.
import { spawnSync } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';

const cwd = realpathSync.native('.');
for (const worker of ['owner-worker', 'client-worker']) {
  rmSync(`${cwd}/dist/${worker}`, { recursive: true, force: true });
  const { status } = spawnSync(
    process.execPath,
    [
      `${cwd}/node_modules/wrangler/bin/wrangler.js`,
      'deploy',
      '--dry-run',
      '--config',
      `src/${worker}/wrangler.jsonc`,
      '--outdir',
      `${cwd}/dist/${worker}`,
    ],
    { cwd, stdio: 'inherit', env: { ...process.env, WRANGLER_SEND_METRICS: 'false' } },
  );
  if (status !== 0) process.exit(status ?? 1);
}
