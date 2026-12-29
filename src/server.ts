import { once } from 'node:events';
import http from 'node:http';
import { getChannels, openTuner, type DeviceConnection } from './airtv/tuner';
import { listenDiscovery } from './hdhomerun';

export async function serve(device: DeviceConnection, options: { port: number; baseUrl: string; deviceId: string; tunerCount?: number }) {
  const channels = await getChannels(device);
  const tunerCount = options.tunerCount ?? 2;
  const active = new Map<string, AbortController>();
  const cleanup = new Set<Promise<void>>();
  let lastStreamError: string | null = null;
  const baseUrl = options.baseUrl.replace(/\/$/, '');
  const discovery = { FriendlyName: 'AirTV 2 Plex Bridge', Manufacturer: 'Custom', ModelNumber: 'HDHR5-2US', FirmwareName: 'airtv-plex-bridge', FirmwareVersion: '20260908', DeviceID: options.deviceId, DeviceAuth: '', BaseURL: baseUrl, LineupURL: `${baseUrl}/lineup.json`, TunerCount: tunerCount };
  const lineup = channels.map(c => ({ GuideNumber: c.number, GuideName: c.name, URL: `${baseUrl}/auto/v${c.number}` }));
  const json = (res: http.ServerResponse, body: unknown, status = 200) => { res.writeHead(status, { 'Content-Type': 'application/json' }); res.end(JSON.stringify(body)); };
  const server = http.createServer(async (req, res) => {
    const url = new URL(req.url ?? '/', baseUrl);
    if (url.pathname === '/discover.json') return json(res, discovery);
    if (url.pathname === '/lineup.json') return json(res, lineup);
    if (url.pathname === '/lineup_status.json') return json(res, { ScanInProgress: 0, ScanPossible: 0, Source: 'Antenna', SourceList: ['Antenna'] });
    if (url.pathname === '/healthz') return json(res, { ready: true, channels: channels.length, activeTuners: active.size, tunerCount, lastStreamError });
    if (url.pathname === '/lineup.m3u') { res.writeHead(200, { 'Content-Type': 'audio/x-mpegurl' }); return res.end('#EXTM3U\n' + lineup.map(c => `#EXTINF:-1 tvg-chno="${c.GuideNumber}",${c.GuideName}\n${c.URL}`).join('\n') + '\n'); }
    if (url.pathname === '/') return json(res, { ...discovery, channels: channels.length, activeTuners: active.size });
    const match = /^\/auto\/v(\d+\.\d+)$/.exec(url.pathname);
    if (!match || !channels.some(c => c.number === match[1])) return json(res, { error: 'Not found' }, 404);
    if (req.method === 'HEAD') { res.writeHead(200, { 'Content-Type': 'video/mp2t' }); return res.end(); }
    if (req.method !== 'GET') return json(res, { error: 'Method not allowed' }, 405);
    if (active.size >= tunerCount) return json(res, { error: 'All bridge tuners are in use' }, 503);
    const id = crypto.randomUUID(); const controller = new AbortController(); active.set(id, controller);
    let finished!: () => void;
    const done = new Promise<void>(resolve => { finished = resolve; }); cleanup.add(done);
    const abort = () => controller.abort(); res.once('close', abort);
    req.once('aborted', abort);
    req.socket.once('close', abort);
    try {
      const tuner = await openTuner(device, match[1]!, controller.signal);
      const { stream } = tuner;
      try {
        const closed = new AbortController();
        const onClose = () => closed.abort();
        stream.once('close', onClose);
        const timer = setTimeout(() => stream.destroy(new Error('AirTV did not deliver media within 45 seconds')), 45000);
        let first: Buffer = Buffer.alloc(0);
        try {
          const signal = AbortSignal.any([controller.signal, closed.signal]);
          while (first.length < 188) {
            signal.throwIfAborted();
            const chunk: Buffer | null = stream.read();
            if (chunk) {
              first = first.length ? Buffer.concat([first, chunk]) : chunk;
              while (first.length >= 188) {
                if (first[0] !== 0x47) throw new Error('Invalid MPEG-TS packet');
                if ((first.readUInt16BE(1) & 0x1fff) !== 0x1fff) break;
                first = first.subarray(188);
              }
              continue;
            }
            if (stream.destroyed || stream.readableEnded) throw stream.errored ?? new Error('AirTV stream ended before delivering media');
            await once(stream, 'readable', { signal }).catch(error => {
              if (!closed.signal.aborted) throw error;
              throw stream.errored ?? new Error('AirTV stream ended before delivering media');
            });
          }
        } finally {
          clearTimeout(timer);
          stream.removeListener('close', onClose);
        }
        lastStreamError = null;
        res.writeHead(200, { 'Content-Type': 'video/mp2t', 'Cache-Control': 'no-store', 'Connection': 'close' });
        res.write(first);
        stream.pipe(res);
        console.log(`Streaming channel ${match[1]}; ${active.size}/${tunerCount} tuners in use`);
        await once(stream, 'close', { signal: controller.signal });
        if (!res.writableEnded) res.destroy();
      } finally { await tuner.close(); }
    } catch (error) {
      if (!controller.signal.aborted && !res.destroyed && !res.headersSent) json(res, { error: String(error) }, 503);
      else res.destroy();
      if (!controller.signal.aborted) { lastStreamError = String(error); console.error(lastStreamError); }
    } finally { active.delete(id); cleanup.delete(done); finished(); res.removeListener('close', abort); req.removeListener('aborted', abort); req.socket.removeListener('close', abort); console.log(`Released channel ${match[1]}; ${active.size}/${tunerCount} tuners in use`); }
  });
  await new Promise<void>((resolve, reject) => { server.once('error', reject); server.listen(options.port, '0.0.0.0', resolve); });
  const discoverySocket = await listenDiscovery(options.deviceId, baseUrl, tunerCount);
  console.log(`AirTV bridge serving ${channels.length} channels at ${baseUrl}`);
  return { server, discovery, close: async () => {
    discoverySocket.close();
    for (const controller of active.values()) controller.abort();
    await Promise.all([
      ...cleanup,
      new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve())),
    ]);
  } };
}
