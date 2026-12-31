import fs from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROJECT_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

export async function prepareRuntimeEnv(root = PROJECT_ROOT) {
  const target = path.join(root, 'linadigital.env');
  const template = path.join(root, 'linadigital.env.example');
  let content;
  try { content = await fs.readFile(template); }
  catch (error) {
    if (error.code === 'ENOENT') throw new Error('linadigital.env.example tidak ditemukan.');
    throw error;
  }
  try {
    await fs.writeFile(target, content, { flag: 'wx', mode: 0o600 });
    await fs.chmod(target, 0o600);
    return { created: true };
  } catch (error) {
    if (error.code === 'EEXIST') return { created: false };
    throw error;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  prepareRuntimeEnv().then(({ created }) => {
    console.log(created
      ? 'linadigital.env dibuat dari template aman. Isi rahasia hanya di file privat ini.'
      : 'linadigital.env sudah ada; file lama dipertahankan tanpa perubahan.');
  }).catch(error => {
    console.error(`Gagal menyiapkan config runtime: ${error.message}`);
    process.exitCode = 1;
  });
}
