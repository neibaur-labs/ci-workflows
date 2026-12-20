// Command-line entry for the override check. The decisions are in
// ../src/override-check.ts, which is tested; this file only reads the lockfile
// and prints the lines. It always exits 0: the check warns and never fails a
// job (neibaur-labs/agent-ops#325).
//
//   node packages/checks/bin/override-check.mjs pnpm-lock.yaml
//
// Needs Node 22.18 or later, which runs the TypeScript source directly.
import { readFileSync } from 'node:fs';
import process from 'node:process';
import { overrideWarnings } from '../src/override-check.ts';

const path = process.argv[2] ?? 'pnpm-lock.yaml';
let text;
try {
  text = readFileSync(path, 'utf8');
} catch {
  text = undefined;
}
const lines = text === undefined ? [`Override check: no ${path}.`] : overrideWarnings(text);
for (const line of lines) process.stdout.write(`${line}\n`);
process.exitCode = 0;
