import dotenv from 'dotenv';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { resolveEnvFile } from './env-path.js';
import { withTelegramFetchDiagnostics } from '../telegram/fetch-diagnostics.js';

// Pterodactyl's SERVER_PORT is the assigned allocation, so it takes precedence
// over stale PORT values. Other hosts continue using PORT normally.
if (String(process.env.SERVER_PORT || '').trim()) {
  process.env.PORT = String(process.env.SERVER_PORT).trim();
}

const loaded = dotenv.config({ path: resolveEnvFile() });
// A missing file is valid on hosts that inject variables through their private environment panel.
if (loaded.error && loaded.error.code !== 'ENOENT') throw loaded.error;

// Make the project-local yt-dlp wrapper discoverable on Pterodactyl without editing shell PATH.
const projectRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const localToolsBin = path.join(projectRoot, 'tools', 'bin');
process.env.PATH = [localToolsBin, process.env.PATH].filter(Boolean).join(path.delimiter);

// Surface only the transport error code for Telegram Bot API fetch failures.
// Never log the URL, as it contains the bot token in its path.
globalThis.fetch = withTelegramFetchDiagnostics(globalThis.fetch);
