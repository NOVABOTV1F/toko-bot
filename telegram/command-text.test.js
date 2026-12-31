import test from 'node:test';
import assert from 'node:assert/strict';
import { parseCommand, commandPrefixes, COMMAND_PREFIXES } from './command-text.js';

test('tiga prefix memetakan ke command yang sama', () => {
  for (const prefix of ['/', '!', '.']) {
    const parsed = parseCommand(`${prefix}menu`);
    assert.ok(parsed, `prefix ${prefix} harus dikenali`);
    assert.equal(parsed.name, 'menu');
    assert.equal(parsed.prefix, prefix);
    assert.equal(parsed.args, '');
  }
});

test('args, nama bot, dan huruf besar diproses aman', () => {
  const acc = parseCommand('!acc TDL-2026-12-31-abcd');
  assert.equal(acc.name, 'acc');
  assert.equal(acc.args, 'TDL-2026-12-31-abcd');
  assert.equal(parseCommand('/MENU  Halo  dunia ').name, 'menu');
  assert.equal(parseCommand('/MENU  Halo  dunia ').args, 'Halo  dunia');
  assert.equal(parseCommand('.play@AccountStoreID_bot joku').name, 'play');
  assert.equal(parseCommand('.play@AccountStoreID_bot joku').botName, 'AccountStoreID_bot');
  assert.equal(parseCommand('.play@AccountStoreID_bot joku').args, 'joku');
});

test('teks biasa bukan command dan tidak dianggap perintah', () => {
  assert.equal(parseCommand('mau tanya kak'), null);
  assert.equal(parseCommand('https://example.com/x'), null);
  assert.equal(parseCommand('!'), null);
  assert.equal(parseCommand('   '), null);
  assert.equal(parseCommand(''), null);
  assert.equal(parseCommand(null), null);
  assert.equal(parseCommand('!!menu'), null, 'prefix ganda bukan command');
});

test('karakter tak terlihat dari copy-paste tidak bikin perintah mati', () => {
  assert.equal(parseCommand('/menu\u200b').name, 'menu');
  assert.equal(parseCommand('\u200b!saldo').name, 'saldo', 'zero-width di depan dibuang supaya tetap dibalas');
  assert.equal(parseCommand('.\u200bplay').name, 'play');
});

test('BOT_PREFIX tambahan digabung, bukan menggantikan / dan ! dan .', () => {
  assert.deepEqual([...COMMAND_PREFIXES], ['/', '!', '.']);
  assert.deepEqual(commandPrefixes({ BOT_PREFIX: '#' }).sort(), ['#', '!', '.', '/'].sort());
  assert.deepEqual(commandPrefixes({}).sort(), ['!', '.', '/'].sort());
  assert.deepEqual(commandPrefixes({ BOT_PREFIX: 'x' }).sort(), ['!', '.', '/', 'x'].sort(), 'huruf tidak boleh jadi prefix');
});
