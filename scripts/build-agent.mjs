// Bundles agent/main.ts into dist/agent.mjs (dependencies stay external; run from the app directory).
import { build } from 'esbuild';
import { execFileSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('..', import.meta.url));
await build({
  entryPoints: [`${root}agent/main.ts`],
  outfile: `${root}dist/agent.mjs`,
  bundle: true,
  platform: 'node',
  format: 'esm',
  target: 'node24',
  packages: 'external',
  alias: { '@': `${root}src` },
  logLevel: 'info',
});

// Smoke check: with no env the bundle must fail on configuration (proves the '@/' alias resolved).
try {
  execFileSync(process.execPath, [`${root}dist/agent.mjs`], { env: { PATH: process.env.PATH }, stdio: 'pipe' });
  console.error('build-agent: dist/agent.mjs started without configuration');
  process.exit(1);
} catch (e) {
  const err = String(e.stderr ?? '');
  if (!/Agent configuration error/.test(err)) {
    console.error('build-agent: smoke check failed (expected a configuration error)');
    process.exit(1);
  }
  console.log('build-agent: smoke check ok (exits with a configuration error)');
}
