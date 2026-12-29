import { expect, spyOn, test } from 'bun:test';
import net from 'node:net';
import * as tuner from '../src/airtv/tuner';
import * as discovery from '../src/hdhomerun';
import { AirTvSession } from '../src/airtv/session';
import { serve } from '../src/server';

const device = { host: '127.0.0.1', credentials: { username: 'test', password: 'test' } };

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
      else stream.push(Buffer.from('sample'));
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
    expect(new TextDecoder().decode((await first.body!.getReader().read()).value)).toBe('sample');
    const failure = await watch();
    expect(failure.status).toBe(503);
    expect(await failure.text()).toContain('lost media');
    const health = await (await fetch(root + '/healthz')).json();
    expect(health).toMatchObject({activeTuners: 1, lastStreamError: 'Error: lost media'});
    const silent = await watch();
    expect(silent.status).toBe(503);
    expect(await silent.text()).toContain('ended before delivering media');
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

test('the first bytes from a paused TCP socket reach the viewer intact', async () => {
  const peer = net.createServer(socket => {
    socket.once('data', () => {
      socket.write('first ');
      setTimeout(() => socket.write('media'), 30);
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
    let body = '';
    while (body.length < 11) {
      const { value, done } = await reader.read();
      if (done) break;
      body += new TextDecoder().decode(value);
    }
    await reader.cancel();
    expect(body).toBe('first media');
  } finally {
    await bridge.close();
    peer.close();
    open.mockRestore();
    channels.mockRestore();
    udp.mockRestore();
  }
});
