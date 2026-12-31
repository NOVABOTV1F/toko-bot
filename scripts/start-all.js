import './load-env.js';
import path from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { enabledServices, telegramStartupDiagnostics } from './service-config.js';
import { createServiceSupervisor } from './service-supervisor.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const services = enabledServices(process.env);
for (const diagnostic of telegramStartupDiagnostics(process.env)) console.warn(diagnostic);
if (!services.length) {
  console.warn('[start-all] tidak ada service yang aktif. Cek WHATSAPP_ENABLED, TELEGRAM_STORE_BOT_TOKEN, TELEGRAM_OWNER_BOT_TOKEN, OWNER_CHAT_ID di linadigital.env (jangan tempel isinya ke chat).');
  console.warn('[start-all] jalankan diagnostik: node scripts/diagnose-toko.js --online');
}

const supervisor = createServiceSupervisor({
  services,
  env: process.env,
  cwd: root,
  spawnImpl: (execPath, argv, options) => spawn(execPath, argv, options),
  logger: console,
});

supervisor.onIdle(code => process.exit(code));
process.on('SIGINT', () => supervisor.stop(0));
process.on('SIGTERM', () => supervisor.stop(0));
process.on('beforeExit', () => { if (!supervisor.isStopping()) supervisor.stop(0); });
supervisor.start();
