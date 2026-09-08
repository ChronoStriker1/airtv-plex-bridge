import { mkdir } from 'node:fs/promises';
import { openTuner } from '../src/airtv/tuner';
import { readCredentials } from '../src/private-files';

const [host, channel = '5.1'] = process.argv.slice(2);
if (!host) throw new Error('Usage: bun scripts/verify-stream.ts DEVICE_IP [CHANNEL]');
await mkdir('.local', { recursive: true, mode: 0o700 });
const device = { host, credentials: await readCredentials() };
// Three sequential acquisitions catch leaked tuner slots on a two-tuner device.
for (let attempt = 1; attempt <= 3; attempt++) {
  const tuner = await openTuner(device, channel);
  const chunks: Buffer[] = [];
  let bytes = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('No sufficient media within 20 seconds')), 20000);
      const finish = (error?: Error) => { clearTimeout(timer); error ? reject(error) : resolve(); };
      tuner.stream.on('data', (chunk: Buffer) => {
        chunks.push(chunk); bytes += chunk.length;
        if (bytes >= 4_000_000) finish();
      });
      tuner.stream.once('error', finish);
      tuner.stream.once('close', () => finish(new Error('Stream closed early')));
      tuner.stream.resume();
    });
    const output = `.local/verify-${attempt}.ts`;
    await Bun.write(output, Buffer.concat(chunks));
    const probe = Bun.spawn(['ffprobe', '-v', 'error', '-show_entries', 'stream=codec_name,width,height', '-of', 'json', output], { stdout: 'pipe', stderr: 'pipe' });
    const result = await new Response(probe.stdout).json();
    const errors = await new Response(probe.stderr).text();
    if (await probe.exited || !result.streams?.some((stream: { codec_name: string }) => stream.codec_name === 'h264')) throw new Error(`Invalid media: ${errors}`);
    console.log({ attempt, bytes, streams: result.streams, warnings: errors });
  } finally { await tuner.close(); }
}
