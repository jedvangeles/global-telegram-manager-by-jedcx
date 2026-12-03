import { mkdir, rename, rm, writeFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { dirname } from 'node:path';
import { sessionPath } from './storage.mjs';

export async function removeTelegramSession(path = sessionPath) {
  await rm(path, { force: true });
}

// write a temp file and rename it so a failed save leaves the old login alone
export async function saveTelegramSession(credentials, { path = sessionPath, signal } = {}) {
  const temporary = path + '.' + randomUUID() + '.tmp';
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  try {
    await writeFile(temporary, JSON.stringify(credentials), { mode: 0o600, flag: 'wx' });
    signal?.throwIfAborted();
    await rename(temporary, path);
  } finally {
    await rm(temporary, { force: true }).catch(() => {});
  }
}


