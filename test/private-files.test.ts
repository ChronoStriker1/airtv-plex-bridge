import { expect, test } from 'bun:test';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { readCredentials, saveCredentials } from '../src/private-files';

test('readCredentials rejects when credentials file is missing', async () => {
  const dir = await mkdtemp(join(tmpdir(), 'airtv-creds-'));
  const previousCwd = process.cwd();
  try {
    process.chdir(dir);
    await expect(readCredentials()).rejects.toThrow();
    await saveCredentials({ username: 'admin', password: 'secret' });
    await expect(readCredentials()).resolves.toEqual({ username: 'admin', password: 'secret' });
  } finally {
    process.chdir(previousCwd);
    await rm(dir, { recursive: true, force: true });
  }
});
