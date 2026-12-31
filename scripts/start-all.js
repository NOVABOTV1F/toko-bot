import './load-env.js';
import { spawn } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { enabledServices, telegramStartupDiagnostics } from './service-config.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const children = [];
let stopping = false;
let exitCode = 0;

function stopAll(code = 0) {
  if (stopping) return;
  stopping = true;
  exitCode = code;
  for (const child of children) {
    if (child.exitCode === null && !child.killed) child.kill('SIGTERM');
  }
  const timer = setTimeout(() => {
    for (const child of children) if (child.exitCode === null) child.kill('SIGKILL');
  }, 8000);
  timer.unref();
}

const services = enabledServices(process.env);
for (const diagnostic of telegramStartupDiagnostics(process.env)) console.warn(diagnostic);

for (const [label, script] of services) {
  const child = spawn(process.execPath, [script], {
    cwd: root,
    env: process.env,
    stdio: 'inherit',
  });
  children.push(child);
  child.on('error', (error) => {
    console.error(`[${label}] failed to start: ${error.message}`);
    stopAll(1);
  });
  child.on('exit', (code, signal) => {
    if (!stopping) {
      console.error(`[${label}] stopped (code=${code ?? 'none'}, signal=${signal ?? 'none'}); stopping the other process.`);
      stopAll(code && code !== 0 ? code : 1);
    }
  });
}

process.on('SIGINT', () => stopAll(0));
process.on('SIGTERM', () => stopAll(0));
process.on('beforeExit', () => { if (!stopping) stopAll(exitCode); });
