import { expect, spyOn, test } from 'bun:test';
import net from 'node:net';
import * as tuner from '../src/airtv/tuner';
import * as discovery from '../src/hdhomerun';
import { AirTvSession } from '../src/airtv/session';
import { serve } from '../src/server';

const device = { host: '127.0.0.1', credentials: { username: 'test', password: 'test' } };

const padding = Buffer.concat([Buffer.from([0x47, 0x1f, 0xff, 0x30]), Buffer.alloc(184, 0xff)]);
const payload = Buffer.concat([Buffer.from([0x47, 0x41, 0x00, 0x10]), Buffer.alloc(184, 0x42)]);

test('a cancelled connection never attaches a stream during stop', async () => {
  const controller = new AbortController();
  const socket = new net.Socket();
  const write = spyOn(socket, 'write').mockReturnValue(true);
  const control = spyOn(AirTvSession, 'connect').mockResolvedValue({
    signal: new AbortController().signal, command: async () => {}, close: async () => {},
  } as unknown as AirTvSession);
  const connect = spyOn(net, 'createConnection').mockImplementation(() => {
    queueMicrotask(() => {
      controller.abort();
      socket.emit('connect');
    });
    return socket;
  });
  try {
    await expect(tuner.openTuner(device, '11.1', controller.signal)).rejects.toThrow();
    expect(write).not.toHaveBeenCalled();
    expect(socket.destroyed).toBe(true);
  } finally {
    socket.destroy();
    connect.mockRestore();
    control.mockRestore();
  }
});

test('a failed first read returns 503 and frees the slot without ending another stream', async () => {
  const channels = spyOn(tuner, 'getChannels').mockResolvedValue([{ number: '11.1', name: 'Test', frequency: 1, signalstrength: 99 }]);
  const udp = spyOn(discovery, 'listenDiscovery').mockResolvedValue({ close() {} } as Awaited<ReturnType<typeof discovery.listenDiscovery>>);
  const streams: net.Socket[] = [];
  const open = spyOn(tuner, 'openTuner').mockImplementation(async () => {
    const stream = new net.Socket();
    streams.push(stream);
    setImmediate(() => {
      if (stream === streams[1]) stream.destroy(new Error('lost media'));
      else if (stream === streams[2]) stream.destroy();
      else if (stream === streams[3]) {
        stream.push(padding);
        stream.push(null);
      } else if (stream === streams[4]) {
        stream.push(payload.subarray(0, 187));
        stream.push(null);
      } else if (stream === streams[5]) stream.push(Buffer.alloc(188));
      else stream.push(payload);
    });
    return { stream, close: async () => { stream.destroy(); } };
  });
  const bridge = await serve(device, { port: 0, baseUrl: 'http://127.0.0.1', deviceId: '12345678' });
  try {
    const address = bridge.server.address() as net.AddressInfo;
    const root = `http://127.0.0.1:${address.port}`;
    const watch = () => fetch(root + '/auto/v11.1', {signal: AbortSignal.timeout(3000)});
    const first = await watch();
    expect(first.status).toBe(200);
    expect(Buffer.from((await first.body!.getReader().read()).value!)).toEqual(payload);
    const failure = await watch();
    expect(failure.status).toBe(503);
    expect(await failure.text()).toContain('lost media');
    const health = await (await fetch(root + '/healthz')).json();
    expect(health).toMatchObject({activeTuners: 1, lastStreamError: 'Error: lost media'});
    const silent = await watch();
    expect(silent.status).toBe(503);
    expect(await silent.text()).toContain('ended before delivering media');
    const empty = await watch();
    expect(empty.status).toBe(503);
    expect(await empty.text()).toContain('ended before delivering media');
    const truncated = await watch();
    expect(truncated.status).toBe(503);
    const malformed = await watch();
    expect(malformed.status).toBe(503);
    expect(await malformed.text()).toContain('Invalid MPEG-TS packet');
    expect((await watch()).status).toBe(200);
    expect((await watch()).status).toBe(503);
    expect(streams[0]!.destroyed).toBe(false);
  } finally {
    for (const stream of streams) stream.destroy();
    await bridge.close();
    open.mockRestore();
    channels.mockRestore();
    udp.mockRestore();
  }
});

test('fragmented padding is skipped and both payload packets reach the viewer intact', async () => {
  const peer = net.createServer(socket => {
    socket.once('data', () => {
      socket.write(padding.subarray(0, 2));
      setTimeout(() => socket.write(Buffer.concat([padding.subarray(2), padding, payload.subarray(0, 17)])), 20);
      setTimeout(() => socket.write(Buffer.concat([payload.subarray(17), payload])), 50);
    });
  });
  await new Promise<void>(resolve => peer.listen(0, '127.0.0.1', resolve));
  const channels = spyOn(tuner, 'getChannels').mockResolvedValue([{ number: '5.1', name: 'Test', frequency: 1, signalstrength: 99 }]);
  const udp = spyOn(discovery, 'listenDiscovery').mockResolvedValue({ close() {} } as Awaited<ReturnType<typeof discovery.listenDiscovery>>);
  const open = spyOn(tuner, 'openTuner').mockImplementation(async () => {
    const stream = net.createConnection({ host: '127.0.0.1', port: (peer.address() as net.AddressInfo).port });
    stream.pause();
    stream.write('start');
    return { stream, close: async () => { stream.destroy(); } };
  });
  const bridge = await serve(device, { port: 0, baseUrl: 'http://127.0.0.1', deviceId: '12345678' });
  try {
    const port = (bridge.server.address() as net.AddressInfo).port;
    const response = await fetch(`http://127.0.0.1:${port}/auto/v5.1`, { signal: AbortSignal.timeout(3000) });
    expect(response.status).toBe(200);
    const reader = response.body!.getReader();
    let body = Buffer.alloc(0);
    while (body.length < 376) {
      const { value, done } = await reader.read();
      if (done) break;
      body = Buffer.concat([body, value]);
    }
    await reader.cancel();
    expect(body).toEqual(Buffer.concat([payload, payload]));
  } finally {
    await bridge.close();
    peer.close();
    open.mockRestore();
    channels.mockRestore();
    udp.mockRestore();
  }
});
