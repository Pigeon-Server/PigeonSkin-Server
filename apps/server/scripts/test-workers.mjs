import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const vitest = fileURLToPath(import.meta.resolve('vitest/vitest.mjs'));
const requested = process.argv.slice(2);
// The legacy Cloudflare pool launches every runtime in a shard together.
const shards = 15;
const invocations = requested.length
  ? [requested]
  : Array.from({ length: shards }, (_, index) => [`--shard=${index + 1}/${shards}`]);

for (const options of invocations) {
  if (!requested.length) console.log(`Worker tests ${options[0]}`);
  const result = spawnSync(process.execPath, [vitest, 'run', ...options], { stdio: 'inherit' });
  if (result.error) throw result.error;
  if (result.signal) throw new Error(`Vitest was terminated by ${result.signal}`);
  if (result.status !== 0) process.exitCode = result.status;
}
