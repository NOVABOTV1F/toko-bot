import test from 'node:test';
import assert from 'node:assert/strict';
import { handlePrivateTelegramUpdate } from './private-agent.js';

test('owner code help explicitly warns that test files cannot be edited', async () => {
  const result = await handlePrivateTelegramUpdate({ message: { text: '/code-help', chat: { id: 11, type: 'private' }, from: { id: 11 } } }, { env: { OWNER_CHAT_ID: '11' } });
  assert.match(result.answer, /test file/i);
});
