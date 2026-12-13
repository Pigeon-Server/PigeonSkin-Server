import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const vitest = fileURLToPath(import.meta.resolve('vitest/vitest.mjs'));

function invoke(args) {
  const result = spawnSync(process.execPath, [vitest, ...args], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Vitest was terminated by ${result.signal}`);
  if (result.status === null) throw new Error('Vitest did not report an exit status');
  return result.status;
}

const requested = process.argv.slice(2);
if (requested.length) {
  process.exitCode = invoke(['run', ...requested]);
} else {
  const directory = mkdtempSync(join(tmpdir(), 'pigeon-test-shards-'));
  try {
    const output = join(directory, 'files.json');
    const status = invoke(['list', '--filesOnly', `--json=${output}`]);
    if (status !== 0) throw new Error(`Vitest failed to list tests (status ${status})`);
    const files = JSON.parse(readFileSync(output, 'utf8'));
    if (!Array.isArray(files) || !files.length) throw new Error('Vitest did not discover any Worker test files');
    // The legacy Cloudflare pool launches every runtime in a shard together.
    const shards = Math.ceil(files.length / 3);
    console.log(`Running ${files.length} Worker test files in ${shards} shards`);
    for (let shard = 1; shard <= shards; shard++) {
      const option = `--shard=${shard}/${shards}`;
      console.log(`Worker tests ${option}`);
      const status = invoke(['run', option]);
      if (status !== 0) process.exitCode = status;
    }
  } finally {
    rmSync(directory, { recursive: true, force: true });
  }
}
