import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export function resolveEnvFile({ env = process.env, cwd = process.cwd(), projectRoot = PROJECT_ROOT } = {}) {
  const requested = String(env.ENV_FILE || '').trim();
  return requested ? path.resolve(cwd, requested) : path.join(projectRoot, 'linadigital.env');
}
