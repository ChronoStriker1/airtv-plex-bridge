import { chmod, mkdir, writeFile } from 'node:fs/promises';

export async function saveCredentials(credentials: { username: string; password: string }) {
  await mkdir('.local', { recursive: true, mode: 0o700 });
  await chmod('.local', 0o700);
  await writeFile('.local/credentials.json', JSON.stringify(credentials), { mode: 0o600 });
  await chmod('.local/credentials.json', 0o600);
}

export async function readCredentials() {
  if (!await Bun.file('.local/credentials.json').exists()) {
    return { username: 'admin', password: process.env.AIRTV_DEVICE_PASSWORD ?? '' };
  }
  const value: unknown = await Bun.file('.local/credentials.json').json();
  if (!value || typeof value !== 'object' || !('username' in value) || !('password' in value)
      || typeof value.username !== 'string' || typeof value.password !== 'string') {
    throw new Error('Device credential file must contain string username and password fields');
  }
  return { username: value.username, password: value.password };
}
