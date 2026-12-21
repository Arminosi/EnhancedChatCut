// Local, self-contained desktop build using the Bridge sources in this repository.
import { execFileSync, spawnSync } from 'node:child_process';
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../', import.meta.url));
const source = join(root, 'bridge');
const run = (exe, args, env = process.env) =>
  execFileSync(exe, args, { cwd: root, stdio: 'inherit', env });
if (process.platform !== 'darwin' || process.arch !== 'arm64') {
  throw new Error('The integrated local build currently targets Apple Silicon macOS.');
}
const python = [process.env.ECC_BUILD_PYTHON, 'python3.12', 'python3.13', 'python3'].find(bin =>
  bin && spawnSync(bin, ['-c', "import sys, platform; sys.exit(not ((3,12) <= sys.version_info[:2] < (3,14) and platform.machine() == 'arm64'))"]).status === 0);
if (!python) throw new Error('Install arm64 Python 3.12/3.13 for the build or set ECC_BUILD_PYTHON.');

const cache = join(root, '.cache', 'jianying');
mkdirSync(cache, { recursive: true });
const temp = mkdtempSync(join(cache, 'build-'));
const bundle = join(cache, 'jybridge');
const py = join(temp, 'env', 'bin', 'python');
const entry = join(temp, 'entry.py');
try {
  run(python, ['-m', 'venv', join(temp, 'env')]);
  run(py, ['-m', 'pip', 'install', '--disable-pip-version-check', '-c', join(source, 'requirements.lock'),
    source, 'pyinstaller==6.22.3']);
  writeFileSync(entry, 'from jianying_bridge.cli import main\nif __name__ == "__main__":\n    main()\n');
  run(py, ['-m', 'PyInstaller', '--noconfirm', '--onedir', '--name', 'jybridge',
    '--collect-data', 'jianying_bridge', '--collect-data', 'pyJianYingDraft',
    '--copy-metadata', 'mcp', '--hidden-import', 'anyio._backends._asyncio',
    '--distpath', cache, '--workpath', join(temp, 'work'), '--specpath', temp, entry]);
  const command = join(bundle, 'jybridge');
  const help = execFileSync(command, ['--help'], {
    cwd: temp, encoding: 'utf8', env: { HOME: temp, JYBRIDGE_HOME: temp, PATH: '/usr/bin:/bin' },
  });
  if (!help.includes('editor-manifest')) throw new Error('Bridge lacks editor-manifest');
  const env = { ...process.env, JYBRIDGE_BIN: command,
    JY_TEST_FIXTURE: join(source, 'artifacts', 'golden', 'landscape') };
  delete env.JY_TEST_RESOURCES;
  run('npm', ['run', 'verify:jianying:bridge'], env);
  console.log('Verified Bridge from', source);
  if (process.argv.includes('--package')) {
    run('npm', ['run', 'desktop:dist:local'], { ...process.env, ECC_BRIDGE_BUNDLE: bundle });
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
