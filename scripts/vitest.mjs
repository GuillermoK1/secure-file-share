// Started from "c:\" instead of "C:\", Vitest loads twice on Windows and runs no tests. The native path fixes the case.
import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
process.chdir(realpathSync.native('.'));
await import(pathToFileURL(`${process.cwd()}/node_modules/vitest/vitest.mjs`).href);
