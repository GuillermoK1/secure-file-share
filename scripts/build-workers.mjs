// A dry run only bundles. Nothing is sent to Cloudflare. Each run also builds its own page.
import { spawn } from 'node:child_process';
import { realpathSync, rmSync } from 'node:fs';
import { fillSampleValues } from './sample-values.mjs';

const cwd = realpathSync.native('.');
const env = fillSampleValues({ ...process.env, WRANGLER_SEND_METRICS: 'false' });

function dryRun(worker) {
  rmSync(`${cwd}/dist/${worker}`, { recursive: true, force: true });
  const child = spawn(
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
    { cwd, env },
  );
  // Kept together, so that the two runs don't mix their lines.
  const output = [];
  child.stdout.on('data', (chunk) => output.push(chunk));
  child.stderr.on('data', (chunk) => output.push(chunk));
  return new Promise((resolve) => {
    child.on('close', (status) => {
      process.stdout.write(Buffer.concat(output));
      resolve(status ?? 1);
    });
  });
}

const statuses = await Promise.all(['owner-worker', 'client-worker'].map(dryRun));
process.exit(statuses.find((status) => status !== 0) ?? 0);
