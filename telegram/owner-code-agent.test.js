import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { applyCodeProposal, getOwnerCodeAudit, listEditableProjectFiles, ownerCodeAgentInternals, proposeCodeChange, readCodeFile, rollbackCodeChange, runOwnerCodeChecks, showCodeProposal } from './owner-code-agent.js';

async function project(t) {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'lina-owner-code-'));
  await fs.mkdir(path.join(root, 'telegram'), { recursive: true });
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  return root;
}
const aiPatch = (oldText, newText) => `<<<OLD>>>\n${oldText}\n<<<NEW>>>\n${newText}\n<<<END>>>`;

test('code-agent lists only approved source and blocks traversal, secrets, dependencies and test edits', async t => {
  const root = await project(t);
  await fs.writeFile(path.join(root, 'telegram/agent.js'), 'export const value = 1;\n');
  await fs.writeFile(path.join(root, 'telegram/agent.test.js'), 'test(\'ok\', () => {});\n');
  const files = await listEditableProjectFiles({ root });
  assert.ok(files.includes('telegram/agent.js'));
  assert.ok(files.includes('telegram/agent.test.js'));
  assert.throws(() => ownerCodeAgentInternals.safeRelativePath('../secret.js'), /relatif/);
  assert.throws(() => ownerCodeAgentInternals.safeRelativePath('linadigital.env'), /Hanya file/);
  assert.throws(() => ownerCodeAgentInternals.safeRelativePath('telegram/agent.test.js'), /Test file/);
  assert.throws(() => ownerCodeAgentInternals.safeRelativePath('bot/src/package.json'), /Hanya file/);
});

test('owner source read redacts contact, key and email values', async t => {
  const root = await project(t);
  await fs.writeFile(path.join(root, 'telegram/agent.js'), "const OWNER_CHAT_ID = '1234567890';\nconst email = 'person@example.com';\nconst key = 'sk-test-123456789012345678901234';\n");
  const result = await readCodeFile('telegram/agent.js', { root });
  assert.doesNotMatch(result.content, /1234567890|person@example.com|sk-test-/);
  assert.match(result.content, /REDACTED/);
});

test('proposal stays staged until explicit apply; successful apply is backed up, tested and audited', async t => {
  const root = await project(t), file = path.join(root, 'telegram/agent.js');
  await fs.writeFile(file, 'export const status = "old";\n');
  const proposal = await proposeCodeChange('telegram/agent.js', 'Ganti nilai status menjadi baru', {
    root, ai: async () => aiPatch('export const status = "old";', 'export const status = "new";'), provider: () => 'test',
  });
  assert.equal(await fs.readFile(file, 'utf8'), 'export const status = "old";\n');
  assert.match((await showCodeProposal(proposal.id, { root })).diff, /status = "new"/);
  const result = await applyCodeProposal(proposal.id, { root, runTests: async testRoot => {
    assert.equal(testRoot, root);
    assert.equal(await fs.readFile(file, 'utf8'), 'export const status = "new";\n');
    return { passed: true, summary: 'test stub lulus.' };
  } });
  assert.equal(result.applied, true);
  assert.match(result.backupId, /^[a-f0-9]{12}$/);
  assert.equal(await fs.readFile(path.join(root, 'data/owner-agent/backups', `${result.backupId}.bak`), 'utf8'), 'export const status = "old";\n');
  const mode = (await fs.stat(path.join(root, 'data/owner-agent/audit.json'))).mode & 0o777;
  assert.equal(mode, 0o600);
  assert.deepEqual((await getOwnerCodeAudit({ root })).map(row => row.action), ['edit-tested', 'edit-started', 'proposal-created']);
});

test('failed tests automatically restore original source and keep an audit record', async t => {
  const root = await project(t), file = path.join(root, 'telegram/agent.js');
  const original = 'export const value = 1;\n';
  await fs.writeFile(file, original);
  const proposal = await proposeCodeChange('telegram/agent.js', 'Ubah nilai sederhana', { root, ai: async () => aiPatch('export const value = 1;', 'export const value = 2;') });
  const result = await applyCodeProposal(proposal.id, { root, runTests: async () => ({ passed: false, summary: 'test gagal.' }) });
  assert.equal(result.rolledBack, true);
  assert.equal(await fs.readFile(file, 'utf8'), original);
  assert.equal((await getOwnerCodeAudit({ root })).find(row => row.action === 'edit-rolled-back')?.test, 'failed');
});

test('file changes since proposal prevent stale edits', async t => {
  const root = await project(t), file = path.join(root, 'telegram/agent.js');
  await fs.writeFile(file, 'export const value = 1;\n');
  const proposal = await proposeCodeChange('telegram/agent.js', 'Ubah nilai sederhana', { root, ai: async () => aiPatch('export const value = 1;', 'export const value = 2;') });
  await fs.writeFile(file, 'export const value = 3;\n');
  await assert.rejects(() => applyCodeProposal(proposal.id, { root, runTests: async () => ({ passed: true }) }), /File berubah/);
  assert.equal(await fs.readFile(file, 'utf8'), 'export const value = 3;\n');
});

test('rollback requires an explicit backup id and reruns tests before retaining the rollback', async t => {
  const root = await project(t), file = path.join(root, 'telegram/agent.js');
  await fs.writeFile(file, 'export const value = 1;\n');
  const proposal = await proposeCodeChange('telegram/agent.js', 'Ubah nilai sederhana', { root, ai: async () => aiPatch('export const value = 1;', 'export const value = 2;') });
  const applied = await applyCodeProposal(proposal.id, { root, runTests: async () => ({ passed: true, summary: 'ok' }) });
  const result = await rollbackCodeChange(applied.backupId, { root, runTests: async () => ({ passed: true, summary: 'rollback tests ok' }) });
  assert.equal(result.rolledBack, true);
  assert.equal(await fs.readFile(file, 'utf8'), 'export const value = 1;\n');
  assert.equal((await getOwnerCodeAudit({ root })).some(row => row.action === 'rollback-applied'), true);
});


test('automatic check runner executes fixed node checks/tests with secret env removed', async t => {
  const root = await project(t);
  await fs.writeFile(path.join(root, 'server.js'), 'export const server = true;\n');
  await fs.writeFile(path.join(root, 'package.json'), '{"type":"module"}\n');
  await fs.writeFile(path.join(root, 'telegram/agent.test.js'), "import test from 'node:test'; test('no secret env', () => { if (process.env.DKEY_API_KEY) throw new Error('secret environment leaked'); });\n");
  const previous = process.env.DKEY_API_KEY;
  process.env.DKEY_API_KEY = 'must-not-enter-tests';
  try {
    const result = await runOwnerCodeChecks(root);
    assert.equal(result.passed, true, result.summary);
    assert.match(result.summary, /node --check 2 file; 1 test lulus\./);
  } finally { if (previous === undefined) delete process.env.DKEY_API_KEY; else process.env.DKEY_API_KEY = previous; }
});
