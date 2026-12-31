import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { prepareRuntimeEnv } from './prepare-runtime-env.js';

test('creates linadigital.env from the safe template with private permissions', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-runtime-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const template = 'PORT=\nOWNER_PASSWORD=\n';
  await fs.writeFile(path.join(root, 'linadigital.env.example'), template);
  assert.deepEqual(await prepareRuntimeEnv(root), { created: true });
  assert.equal(await fs.readFile(path.join(root, 'linadigital.env'), 'utf8'), template);
  const mode = (await fs.stat(path.join(root, 'linadigital.env'))).mode & 0o777;
  assert.equal(mode, 0o600);
});

test('preserves an existing private linadigital.env without rewriting it', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-runtime-env-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  await fs.writeFile(path.join(root, 'linadigital.env.example'), 'OWNER_PASSWORD=\n');
  const target = path.join(root, 'linadigital.env');
  await fs.writeFile(target, 'OWNER_PASSWORD=private-value\n', { mode: 0o640 });
  assert.deepEqual(await prepareRuntimeEnv(root), { created: false });
  assert.equal(await fs.readFile(target, 'utf8'), 'OWNER_PASSWORD=private-value\n');
  assert.equal((await fs.stat(target)).mode & 0o777, 0o640);
});
