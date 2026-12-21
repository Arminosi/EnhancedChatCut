// Run with npm run verify:jianying:dialog on a machine with a display.
import { execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { buildSync } from 'esbuild';
import electron from 'electron';

const temp = mkdtempSync(join(tmpdir(), 'ecc-dialog-'));
const outfile = join(temp, 'dialog.cjs');
try {
  buildSync({
    entryPoints: ['desktop/jianying-dialog-test.ts'], platform: 'node', format: 'cjs',
    outfile, bundle: true, external: ['electron'],
  });
  const env = { ...process.env };
  delete env.ELECTRON_RUN_AS_NODE;
  execFileSync(electron, [outfile, '--user-data-dir=' + join(temp, 'profile')], {
    stdio: 'inherit', timeout: 45000, env,
  });
} finally {
  rmSync(temp, { recursive: true, force: true });
}
