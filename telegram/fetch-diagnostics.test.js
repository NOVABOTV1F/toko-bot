import test from 'node:test';
import assert from 'node:assert/strict';
import { withTelegramFetchDiagnostics } from './fetch-diagnostics.js';

test('logs safe cause code for Telegram API transport errors without exposing bot token or URL', async () => {
  const token = '123456:secret-token';
  const logs = [];
  const wrapped = withTelegramFetchDiagnostics(async () => {
    throw new TypeError(`fetch failed for https://api.telegram.org/bot${token}/getUpdates`, {
      cause: Object.assign(new Error('connect reset'), { code: 'ECONNRESET', syscall: 'connect' }),
    });
  }, { error: line => logs.push(line) });
  await assert.rejects(wrapped(`https://api.telegram.org/bot${token}/getUpdates`), /fetch failed/);
  assert.deepEqual(logs, ['[telegram-network] API fetch failed: ECONNRESET (CONNECT)']);
  assert.doesNotMatch(logs.join(' '), /secret-token|123456:|api[.]telegram[.]org/);
});

test('does not log ordinary or non-Telegram fetch failures', async () => {
  const logs = [];
  const wrapped = withTelegramFetchDiagnostics(async () => { throw new Error('failed'); }, { error: line => logs.push(line) });
  await assert.rejects(wrapped('https://example.com/'), /failed/);
  assert.deepEqual(logs, []);
});

test('passes through successful Telegram API requests', async () => {
  const logs = [];
  const response = { ok: true, status: 200 };
  const wrapped = withTelegramFetchDiagnostics(async () => response, { error: line => logs.push(line) });
  assert.equal(await wrapped(new Request('https://api.telegram.org/bot123456:secret-token/getMe')), response);
  assert.deepEqual(logs, []);
});
