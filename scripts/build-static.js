import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const out = path.join(root, 'dist');
const assets = path.join(out, 'assets');
await fs.mkdir(assets, { recursive: true });
await fs.copyFile(path.join(root, 'index.html'), path.join(out, 'index.html'));
for (const name of ['style.css', 'app.js', 'config.js']) {
  await fs.copyFile(path.join(root, 'public', name), path.join(assets, name));
}
const qrSource = path.join(root, 'public', 'allpayment.png');
const qrTarget = path.join(assets, 'allpayment.png');
try { await fs.copyFile(qrSource, qrTarget); }
catch (error) { if (error.code !== 'ENOENT') throw error; await fs.rm(qrTarget, { force: true }); }
console.log('Static website built in dist/. Upload dist/ as the website root.');
