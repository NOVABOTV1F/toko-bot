import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { downloadLocalMp3, downloadLocalVideo } from './local-downloader.js';

test('local downloader reports installation instructions when yt-dlp is absent', async () => {
  await assert.rejects(downloadLocalMp3('https://youtu.be/abc', { env: { YT_DLP_PATH: '/no/such/aria-yt-dlp' } }), /install-tools\.sh --install/);
});

test('local downloader rejects a host outside the downloader allowlist', async () => {
  await assert.rejects(downloadLocalVideo('https://example.com/video'), /Host yang didukung/);
});

test('YouTube Shorts-style video URL uses Node JS runtime, tries format fallbacks, and removes temp files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => {
    calls.push(args);
    if (calls.length < 3) throw Object.assign(new Error('format unavailable'), { stderr: 'ERROR: Requested format is not available' });
    const output = args[args.indexOf('-o') + 1].replace('%(id)s.%(ext)s', 'legal-sample.mp4');
    await fs.writeFile(output, Buffer.from('public-safe sample'));
    return { stdout: `${output}\n` };
  };
  const result = await downloadLocalVideo('https://www.youtube.com/shorts/abc', { execImpl, rootDir: root, env: {} });
  assert.equal(result.mime, 'video/mp4');
  assert.equal(result.buffer.toString(), 'public-safe sample');
  assert.equal(calls.length, 3);
  for (const args of calls) {
    const runtime = args.indexOf('--js-runtimes');
    assert.notEqual(runtime, -1);
    assert.equal(args[runtime + 1], 'node');
  }
  assert.equal(calls[0][calls[0].indexOf('-f') + 1], 'best[ext=mp4]/best');
  assert.equal(calls[1][calls[1].indexOf('-f') + 1], 'bv*+ba/b');
  assert.equal(calls[2][calls[2].indexOf('-f') + 1], 'b');
  assert.deepEqual(await fs.readdir(root), []);
});

test('local audio uses a best-premerged fallback and cleans up failed temporary files', async t => {
  const root = await fs.mkdtemp(path.join(os.tmpdir(), 'aria-ytdlp-fail-'));
  t.after(() => fs.rm(root, { recursive: true, force: true }));
  const calls = [];
  const execImpl = async (_bin, args) => { calls.push(args); throw Object.assign(new Error('format unavailable'), { stderr: 'ERROR: Requested format is not available' }); };
  await assert.rejects(downloadLocalMp3('https://youtube.com/watch?v=abc', { execImpl, rootDir: root, env: {} }), /yt-dlp|YouTube/);
  assert.equal(calls.length, 2);
  assert.deepEqual(calls.map(args => args[args.indexOf('-f') + 1]), ['bestaudio/best', 'b']);
  assert.ok(calls.every(args => args.includes('--js-runtimes') && args.includes('node')));
  assert.deepEqual(await fs.readdir(root), []);
});

test('local downloader explains that a YouTube Community Post needs its embedded video link', async () => {
  let called = false;
  await assert.rejects(
    downloadLocalVideo('https://www.youtube.com/post/UgkxExample?si=tracking', { execImpl: async () => { called = true; }, env: {} }),
    /Community Post bukan tautan video langsung.*\/watch.*\/shorts/,
  );
  assert.equal(called, false);
});
