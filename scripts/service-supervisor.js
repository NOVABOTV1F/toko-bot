/**
 * Penjaga proses untuk npm start.
 *
 * Versi lama: satu service keluar -> semua service lain ikut dimatikan,
 * akibatnya website dan dua bot Telegram "diem total" sekaligus.
 * Versi ini: tiap service dipantau sendiri, di-restart dengan backoff,
 * dan service lain tetap hidup. Tidak ada token/URL/isi pesan yang ditulis ke log.
 */
const truthy = (value, fallback = true) => {
  if (value === undefined || value === null || String(value).trim() === '') return fallback;
  return /^(1|true|yes|on)$/i.test(String(value).trim());
};
const int = (value, min, max, fallback) => {
  const parsed = Number(value);
  return Number.isFinite(parsed) ? Math.min(max, Math.max(min, Math.round(parsed))) : fallback;
};

export function supervisorSettings(env = process.env) {
  return {
    restartEnabled: truthy(env.SERVICE_RESTART, true),
    maxRestarts: int(env.SERVICE_RESTART_MAX, 0, 1000, 25),
    baseMs: int(env.SERVICE_RESTART_BASE_MS, 200, 60_000, 2_000),
    maxMs: int(env.SERVICE_RESTART_MAX_MS, 1_000, 900_000, 60_000),
    stableAfterMs: int(env.SERVICE_RESTART_STABLE_MS, 5_000, 3_600_000, 60_000),
  };
}

export function createServiceSupervisor({
  services = [],
  spawnImpl,
  env = process.env,
  execPath = process.execPath,
  cwd = process.cwd(),
  timers = { setTimeout, clearTimeout, setInterval, clearInterval },
  logger = console,
  clock = () => Date.now(),
} = {}) {
  if (typeof spawnImpl !== 'function') throw new Error('spawnImpl wajib berupa fungsi.');
  const settings = supervisorSettings(env);
  const states = new Map();
  let stopping = false;
  let exitCode = 0;
  let onIdle = null;

  const log = (level, line) => { if (typeof logger?.[level] === 'function') logger[level](line); };

  for (const [label, script] of services) {
    states.set(label, { label, script, child: null, timer: null, wanted: true, restarts: 0, attempts: 0, startedAt: 0, lastStableAt: 0, gaveUp: false, cleanSkip: false, lastReason: '' });
  }

  function schedule(label, delayMs) {
    const state = states.get(label);
    if (!state || stopping) return;
    if (state.timer) timers.clearTimeout(state.timer);
    state.timer = timers.setTimeout(() => { state.timer = null; launch(label); }, delayMs);
    state.timer?.unref?.();
  }

  function launch(label) {
    const state = states.get(label);
    if (!state || stopping || !state.wanted) return;
    state.attempts += 1;
    state.startedAt = clock();
    const child = spawnImpl(execPath, [state.script], { cwd, env, stdio: 'inherit' });
    state.child = child;
    log('log', `[${label}] process mulai (pid ${child?.pid ?? '?'}, percobaan ${state.attempts})`);

    child?.on?.('error', error => {
      const message = String(error?.message || error).replace(/https?:\/\/\S+/gi, '[tautan]').slice(0, 200);
      log('error', `[${label}] gagal menjalankan proses: ${message}`);
      afterExit(label, null, 'spawn-error');
    });
    child?.on?.('exit', (code, signal) => {
      state.child = null;
      afterExit(label, code === null ? signal : code, signal ? `signal-${signal}` : `code-${code}`);
    });
  }

  function afterExit(label, code, reason) {
    const state = states.get(label);
    if (!state) return;
    state.lastReason = reason;
    if (stopping) return;
    const ranMs = clock() - (state.startedAt || clock());
    if (code === 0 && state.attempts <= 1 && ranMs < settings.stableAfterMs) {
      state.wanted = false;
      state.cleanSkip = true;
      log('log', `[${label}] berhenti normal sebelum pernah melayani (${reason}); service ini dilewati, service lain tetap jalan.`);
      idle();
      return;
    }
    log('error', `[${label}] keluar (${reason}, ${Math.round(ranMs / 1000)}s berjalan); service lain tetap jalan.`);
    if (!settings.restartEnabled) {
      state.wanted = false;
      log('error', `[${label}] SERVICE_RESTART=off, tidak di-restart. Start ulang dari panel setelah perbaikan.`);
      idle();
      return;
    }
    if (ranMs > settings.stableAfterMs) state.restarts = 0;
    if (state.restarts >= settings.maxRestarts) {
      state.wanted = false;
      state.gaveUp = true;
      log('error', `[${label}] ${state.restarts}x restart tetap mati (sebab terakhir ${reason}); berhenti mencoba ulang supaya log tidak banjir. Service lain tetap jalan.`);
      exitCode = exitCode || 1;
      idle();
      return;
    }
    state.restarts += 1;
    const delay = Math.min(settings.maxMs, settings.baseMs * (2 ** Math.min(5, state.restarts - 1)));
    log('error', `[${label}] restart ke-${state.restarts} dalam ${Math.round(delay / 100) / 10}s (sebab ${reason}).`);
    schedule(label, delay);
  }

  function idle() {
    const alive = [...states.values()].some(state => state.child);
    if (alive || stopping) return;
    const gaveUp = [...states.values()].filter(state => state.gaveUp).map(state => state.label);
    const skipped = [...states.values()].filter(state => state.cleanSkip).map(state => state.label);
    if (gaveUp.length) log('error', `[start-all] service berhenti permanen: ${gaveUp.join(', ')}. Perbaiki konfigurasi lalu start ulang.`);
    if (skipped.length) log('log', `[start-all] service dilewati (config belum lengkap): ${skipped.join(', ')}`);
    onIdle?.(gaveUp.length ? (exitCode || 1) : exitCode);
  }

  const stabilityTimer = timers.setInterval(() => {
    for (const state of states.values()) {
      if (state.child && clock() - state.startedAt > settings.stableAfterMs) {
        state.lastStableAt = clock();
        if (state.restarts) state.restarts = 0;
      }
    }
  }, Math.max(1_000, Math.round(settings.stableAfterMs / 2)));
  stabilityTimer?.unref?.();

  return {
    settings,
    start() { for (const label of states.keys()) launch(label); },
    stop(code = 0) {
      stopping = true;
      exitCode = code;
      timers.clearInterval(stabilityTimer);
      for (const state of states.values()) {
        state.wanted = false;
        if (state.timer) { timers.clearTimeout(state.timer); state.timer = null; }
        if (state.child?.exitCode === null && state.child?.kill) state.child.kill('SIGTERM');
      }
    },
    isStopping: () => stopping,
    getState: () => [...states.values()].map(state => ({
      label: state.label, pid: state.child?.pid ?? null, attempts: state.attempts,
      restarts: state.restarts, wanted: state.wanted, gaveUp: state.gaveUp,
      cleanSkip: state.cleanSkip, lastReason: state.lastReason,
    })),
    onIdle(handler) { onIdle = handler; },
  };
}
