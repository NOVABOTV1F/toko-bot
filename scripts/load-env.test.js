import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawnSync } from 'node:child_process';
import { resolveEnvFile } from './env-path.js';

const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

test('defaults to the project-root linadigital.env and honors ENV_FILE override', () => {
  assert.equal(resolveEnvFile({ env: {}, cwd: '/tmp', projectRoot }), path.join(projectRoot, 'linadigital.env'));
  assert.equal(resolveEnvFile({ env: { ENV_FILE: 'private/custom.env' }, cwd: '/srv/app', projectRoot }), '/srv/app/private/custom.env');
});

test('dotenv loads the selected file without overriding panel-provided values', async t => {
  const dir = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-env-loader-'));
  t.after(() => fs.rm(dir, { recursive: true, force: true }));
  const file = path.join(dir, 'linadigital.env');
  await fs.writeFile(file, 'LOADER_FILE_VALUE=from-file\nLOADER_PRECEDENCE=from-file\n');
  const loader = new URL('./load-env.js', import.meta.url).href;
  const code = `await import(${JSON.stringify(loader)}); console.log(JSON.stringify({file:process.env.LOADER_FILE_VALUE,panel:process.env.LOADER_PRECEDENCE,path:process.env.PATH}))`;
  const env = { ...process.env, ENV_FILE: file, LOADER_PRECEDENCE: 'from-panel' };
  delete env.LOADER_FILE_VALUE;
  const run = spawnSync(process.execPath, ['--input-type=module', '-e', code], { encoding: 'utf8', env });
  assert.equal(run.status, 0, run.stderr);
  const result = JSON.parse(run.stdout.trim());
  assert.equal(result.file, 'from-file');
  assert.equal(result.panel, 'from-panel');
  assert.ok(result.path.split(path.delimiter).includes(path.join(projectRoot, 'tools', 'bin')));
});
