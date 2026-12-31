import test from 'node:test';
import assert from 'node:assert/strict';
import { createServiceSupervisor, supervisorSettings } from './service-supervisor.js';

// Timer palsu supaya tes selesai seketika tanpa tidur betulan.
function fakeTimers() {
  let nowValue = 0;
  const pending = new Map();
  let next = 1;
  return {
    now: () => nowValue,
    advance(ms) {
      const target = nowValue + ms;
      const due = [...pending.entries()]
        .filter(([, job]) => job.at <= target)
        .sort((a, b) => a[1].at - b[1].at);
      for (const [id, job] of due) {
        pending.delete(id);
        nowValue = Math.max(nowValue, job.at);
        job.fn();
      }
      nowValue = target;
    },
    setTimeout(fn, ms) { const id = next++; pending.set(id, { fn, at: nowValue + Math.max(0, ms) }); return id; },
    clearTimeout(id) { pending.delete(id); },
    setInterval() { return 999; },
    clearInterval() {},
    pendingCount: () => pending.size,
  };
}

function fakeSpawn(scriptLog) {
  const children = [];
  return {
    spawnImpl(_exec, argv) {
      const script = String(argv[0] || '');
      scriptLog.push(path.basename(script));
      const child = {
        pid: 4000 + children.length,
        exitCode: null,
        listeners: {},
        killedWith: null,
        on(event, fn) { (this.listeners[event] ||= []).push(fn); return this; },
        kill(signal) { this.killedWith = signal; this.exitCode = null; this.emit('exit', null, signal || 'SIGTERM'); return true; },
        emit(event, ...args) { for (const fn of this.listeners[event] || []) fn(...args); },
        crash(code = 1) { if (this.exitCode !== null) return; this.exitCode = code; this.emit('exit', code, null); },
      };
      children.push(child);
      return child;
    },
    children,
  };
}

import path from 'node:path';

function harness(services = [['telegram-customer-store', '/repo/telegram/store-poller.js'], ['website', '/repo/server.js']], env = {}) {
  const timers = fakeTimers();
  const log = [];
  const logger = { log: line => log.push(String(line)), error: line => log.push(String(line)), warn: line => log.push(String(line)) };
  const scriptLog = [];
  const { spawnImpl, children } = fakeSpawn(scriptLog);
  const supervisor = createServiceSupervisor({
    services,
    spawnImpl,
    env,
    cwd: '/repo',
    execPath: 'node',
    timers,
    logger,
    clock: timers.now,
  });
  let idleCode = null;
  supervisor.onIdle(code => { idleCode = code; });
  return { supervisor, timers, log, scriptLog, children, idle: () => idleCode };
}

test('service yang crash hanya di-restart sendiri, service lain tidak ikut mati', () => {
  const h = harness();
  h.supervisor.start();
  assert.deepEqual(h.scriptLog, ['store-poller.js', 'server.js'], 'semua service dijalankan sekali di awal');
  const [store, website] = h.children;

  store.crash(1);
  assert.equal(website.exitCode, null, 'website tidak boleh ikut dimatikan');
  assert.equal(website.killedWith, null, 'tidak ada SIGTERM ke service tetangga');
  assert.match(h.log.join('\n'), /keluar \(code-1/);
  assert.ok(h.timers.pendingCount() >= 1, 'restart dijadwalkan dengan backoff');

  h.timers.advance(3000);
  assert.equal(h.scriptLog.filter(name => name === 'store-poller.js').length, 2, 'store-poller di-restart');
  assert.equal(h.scriptLog.filter(name => name === 'server.js').length, 1, 'website tidak di-restart ulang');
});

test('restart ber-backoff dan berhenti setelah batas, tanpa membunuh service lain', () => {
  const h = harness([['telegram-customer-store', '/repo/telegram/store-poller.js']], { SERVICE_RESTART_MAX: '2', SERVICE_RESTART_BASE_MS: '1000', SERVICE_RESTART_MAX_MS: '4000' });
  h.supervisor.start();
  for (let i = 0; i < 6; i += 1) {
    const alive = h.children.at(-1);
    if (!alive || alive.exitCode !== null) break;
    alive.crash(1);
    h.timers.advance(5000);
  }
  const states = h.supervisor.getState();
  assert.equal(states[0].gaveUp, true, 'harus menyerah setelah SERVICE_RESTART_MAX');
  assert.equal(states[0].restarts, 2);
  assert.equal(h.idle(), 1, 'exit code non-zero supaya panel menganggap service gagal');
  assert.match(h.log.join('\n'), /berhenti permanen/);
});

test('service yang keluar normal sebelum pernah melayani dilewati, bukan bikin semua berhenti', () => {
  const h = harness();
  h.supervisor.start();
  const [store, website] = h.children;
  // store-poller keluar 0 karena token belum diset (kasus lama: seluruh stack mati).
  store.crash(0);
  assert.equal(store.exitCode, 0);
  assert.equal(website.exitCode, null, 'website harus tetap hidup');
  assert.equal(h.supervisor.getState()[0].cleanSkip, true);
  assert.match(h.log.join('\n'), /dilewati, service lain tetap jalan/);
  assert.equal(h.timers.pendingCount(), 0, 'service yang berhenti normal tidak di-restart spam');
});

test('spawn error (mis. file hilang) dipantau dan di-restart, tidakUnhandled', () => {
  const h = harness([['whatsapp-bot', '/repo/whatsapp-bot/bot/src/index.js']]);
  h.supervisor.start();
  h.children[0].emit('error', Object.assign(new Error('spawn node ENOENT https://secret-host/token'), { code: 'ENOENT' }));
  const joined = h.log.join('\n');
  assert.match(joined, /gagal menjalankan proses/);
  assert.doesNotMatch(joined, /secret-host|token/, 'pesan error tidak boleh membocorkan URL/token');
  h.timers.advance(3000);
  assert.equal(h.scriptLog.length, 2, 'dicoba ulang');
});

test('stop() mengirim SIGTERM ke semua child dan membatalkan jadwal restart', () => {
  const h = harness();
  h.supervisor.start();
  h.children[0].crash(1);
  h.supervisor.stop(0);
  assert.equal(h.children[1].killedWith, 'SIGTERM');
  assert.equal(h.idle(), null, 'tidak ada laporan idle palsu saat dihentikan manual');
  h.timers.advance(60000);
  assert.equal(h.scriptLog.length, 2, 'restart dibatalkan setelah stop()');
});

test('pengaturan supervisor memakai env dengan batas aman', () => {
  assert.deepEqual(
    { ...supervisorSettings({ SERVICE_RESTART_MAX: '5', SERVICE_RESTART_BASE_MS: '100', SERVICE_RESTART_STABLE_MS: '100000000' }) },
    { restartEnabled: true, maxRestarts: 5, baseMs: 200, maxMs: 60000, stableAfterMs: 100000000 > 3_600_000 ? 3_600_000 : 100000000 },
  );
  assert.equal(supervisorSettings({ SERVICE_RESTART: 'off' }).restartEnabled, false);
  assert.equal(supervisorSettings({}).restartEnabled, true, 'default: restart aktif supaya bot tidak diem total');
});
