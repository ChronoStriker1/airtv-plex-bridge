import { once } from 'node:events';
import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { AirTvSession } from './session';

export interface Channel { name: string; number: string; frequency: number; signalstrength: number }
export interface DeviceConnection { host: string; port?: number; credentials: { username: string; password: string } }

export function parseChannels(payload: Buffer): Channel[] {
  // AirTV prefixes its JSON with a legacy length field that is not the JSON byte length.
  const value: unknown = JSON.parse(payload.subarray(4).toString('utf8').replace(/\0+$/, ''));
  if (!value || typeof value !== 'object' || !('channellist' in value) || !Array.isArray(value.channellist)) throw new Error('AirTV response has no channel list');
  return value.channellist.map((channel: unknown) => {
    if (!channel || typeof channel !== 'object' || !('name' in channel) || typeof channel.name !== 'string' || !('number' in channel) || typeof channel.number !== 'string' || !/^\d+\.\d+$/.test(channel.number) || !('frequency' in channel) || typeof channel.frequency !== 'number' || !('signalstrength' in channel) || typeof channel.signalstrength !== 'number') throw new Error('Invalid AirTV channel entry');
    return { name: channel.name.trim(), number: channel.number, frequency: channel.frequency, signalstrength: channel.signalstrength };
  });
}

export async function getChannels(device: DeviceConnection) {
  const session = await AirTvSession.connect(device.host, device.credentials, device.port);
  try {
    const request = Buffer.alloc(256); request.writeUInt32LE(0x400);
    return parseChannels((await session.command(0x8a, request)).payload);
  } finally { await session.close(); }
}

export function channelSelection(number: string, action: 1 | 3 = 1) {
  if (!/^\d+\.\d+$/.test(number)) throw new Error('Expected a major.minor channel number');
  const [major, minor] = number.split('.').map(Number);
  if (major! > 65535 || minor! > 65535) throw new Error('Channel number out of range');
  const payload = Buffer.alloc(8); payload.writeUInt32LE(action); payload.writeUInt16LE(major!, 4); payload.writeUInt16LE(minor!, 6);
  return payload;
}

// Encoder fields observed on AirTV 2. The local transport provides standard H.264/AAC TS.
export function encoderParameters(resolution = 16, bitrateKbps = 8000) {
  if (![5, 12, 16].includes(resolution) || !Number.isInteger(bitrateKbps) || bitrateKbps < 500 || bitrateKbps > 16000) throw new Error('Invalid AirTV encoder settings');
  const payload = Buffer.alloc(160);
  // The app's partial-update flags leave the encoder at its prior resolution.
  // Full-update flags are required for the requested resolution to take effect.
  [0xff, 0xff, resolution, 1, (30 << 16) | bitrateKbps, 0x10001, 3, 1, 96, 0x9f, 11].forEach((value, i) => payload.writeUInt32LE(value, i * 4));
  // This seed belongs to stream encryption negotiation; no account credentials are embedded.
  randomBytes(16).copy(payload, 44);
  payload.writeUInt32LE(0x1002020, 60);
  return payload;
}

export async function openTuner(device: DeviceConnection, channel: string, signal?: AbortSignal) {
  signal?.throwIfAborted();
  const session = await AirTvSession.connect(device.host, device.credentials, device.port);
  let stream: net.Socket | undefined;
  let heartbeat: ReturnType<typeof setInterval> | undefined;
  let acquisitionAttempted = false;
  let closing: Promise<void> | undefined;
  const close = () => {
    closing ??= Promise.resolve().then(async () => {
      if (heartbeat) clearInterval(heartbeat);
      signal?.removeEventListener('abort', abort);
      session.signal.removeEventListener('abort', abort);
      try {
        // Native start=1 pairs with stop=3 on this same control session.
        // Socket close/logout alone can leave the AirTV tuner allocated.
        if (acquisitionAttempted) await session.command(0x7e, channelSelection(channel, 3), 3000);
      } finally {
        stream?.destroy();
        await session.close();
      }
    });
    return closing;
  };
  const abort = () => { void close().catch(() => {}); };
  try {
    signal?.throwIfAborted();
    acquisitionAttempted = true;
    // Stop only our own session; never evict another viewer.
    await session.command(0x7e, channelSelection(channel));
    signal?.throwIfAborted();
    const capabilities = Buffer.alloc(96);
    Buffer.from('cf0f000014000800401f200001003c000000bd00000000000400100060000600', 'hex').copy(capabilities);
    await session.command(0xa6, capabilities);
    signal?.throwIfAborted();
    await session.command(0xb5, encoderParameters());
    signal?.throwIfAborted();
    stream = net.createConnection({ host: device.host, port: device.port ?? 5401 });
    stream.pause();
    stream.on('error', abort);
    stream.on('close', abort);
    heartbeat = setInterval(() => session.keepalive(), 3000);
    signal?.addEventListener('abort', abort, { once: true });
    session.signal.addEventListener('abort', abort, { once: true });
    const cancelled = signal ? AbortSignal.any([signal, session.signal]) : session.signal;
    const timer = setTimeout(() => stream?.destroy(new Error('AirTV stream connection timed out')), 5000);
    try {
      await once(stream, 'connect', { signal: cancelled });
      cancelled.throwIfAborted();
      stream.write(`GET /stream.asf HTTP/1.1\r\nAccept: */*\r\nPragma: Sling-Connection-Type=Stream, Session-Id=${session.sessionId}\r\n\r\n`);
    } finally { clearTimeout(timer); }
    return { stream, close };
  } catch (error) { await close().catch(() => {}); throw error; }
}
