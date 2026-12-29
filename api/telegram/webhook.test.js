import test from 'node:test';
import assert from 'node:assert/strict';
import handler from './webhook.js';

test('Telegram webhook rejects requests without the configured Telegram secret', async () => {
  const old = process.env.TELEGRAM_WEBHOOK_SECRET;
  process.env.TELEGRAM_WEBHOOK_SECRET = 'test-secret';
  const res = { statusCode: 200, status(code) { this.statusCode = code; return this; }, json(data) { this.data = data; return this; } };
  try {
    await handler({ method: 'POST', headers: { 'x-telegram-bot-api-secret-token': 'wrong' }, body: {} }, res);
    assert.equal(res.statusCode, 401);
    assert.deepEqual(res.data, { ok: false });
  } finally { if (old === undefined) delete process.env.TELEGRAM_WEBHOOK_SECRET; else process.env.TELEGRAM_WEBHOOK_SECRET = old; }
});
