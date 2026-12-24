// The type checks don't depend on each other, so they run at the same time.
import { spawn } from 'node:child_process';
import { realpathSync } from 'node:fs';

const cwd = realpathSync.native('.');
const tsc = `${cwd}/node_modules/typescript/bin/tsc`;
const vueTsc = `${cwd}/node_modules/vue-tsc/bin/vue-tsc.js`;
const checks = [
  [tsc, '--noEmit'],
  [tsc, '--noEmit', '-p', 'tsconfig.workers.json'],
  [tsc, '--noEmit', '-p', 'test'],
  [vueTsc, '--noEmit', '-p', 'tsconfig.pages.json'],
];

const statuses = await Promise.all(
  checks.map(
    (args) =>
      new Promise((resolve) => {
        spawn(process.execPath, args, { cwd, stdio: 'inherit' }).on('close', (status) => resolve(status ?? 1));
      }),
  ),
);
process.exit(statuses.find((status) => status !== 0) ?? 0);
