import { mkdir } from 'node:fs/promises';
import { discover, parseDiscoveryReply } from './airtv/discovery';
import { inspectAuthentication } from './airtv/native';
import { readPcap, reassemble, decodeControl, extractLogin } from './airtv/capture';
import { readCredentials, saveCredentials } from './private-files';
import { serve } from './server';
import { getChannels } from './airtv/tuner';
import { deviceId } from './hdhomerun';

const [command, target, bindAddress] = process.argv.slice(2);
if (command === 'serve' && target && bindAddress) {
  const baseUrl = new URL(bindAddress);
  const bridge = await serve({ host: target, credentials: await readCredentials() }, { port: Number(baseUrl.port || 80), baseUrl: baseUrl.origin, deviceId: process.env.AIRTV_BRIDGE_ID ?? deviceId(0x12345670) });
  for (const signal of ['SIGINT', 'SIGTERM'] as const) process.once(signal, () => { void bridge.close().then(() => process.exit(0)); });
} else if (command === 'channels' && target) {
  console.log(await getChannels({ host: target, credentials: await readCredentials() }));
} else if (command === 'discover' && target) {
  const replies = await discover(target, bindAddress);
  await mkdir('.local', { recursive: true, mode: 0o700 });
  for (const [index, reply] of replies.entries()) {
    await Bun.write(`.local/discovery-${index}.bin`, reply.data);
    try {
      const device = parseDiscoveryReply(reply.data, reply.address);
      await Bun.write('.local/device.json', JSON.stringify(device, null, 2));
      console.log({ ...device, finderId: `[redacted, ending ${device.finderId.slice(-4)}]` });
    } catch (error) {
      console.log({ address: reply.address, bytes: reply.data.length, error: String(error) });
    }
  }
  console.log(`${replies.length} replies; raw evidence is saved under .local/`);
} else if (command === 'inspect-auth' && target) {
  const credentials = await readCredentials();
  const reply = await inspectAuthentication(target, Number(bindAddress ?? 5401), credentials.username, credentials.password);
  await mkdir('.local', { recursive: true, mode: 0o700 });
  await Bun.write('.local/auth-response.bin', reply.wire);
  console.log(reply.header);
} else if (command === 'analyze-capture' && target && bindAddress) {
  const packets = readPcap(Buffer.from(await Bun.file(target).arrayBuffer()));
  const flows = reassemble(packets.filter(p => p.source === bindAddress || p.destination === bindAddress));
  await mkdir('.local', { recursive: true, mode: 0o700 });
  const summary = [];
  for (const flow of flows) {
    const frames = decodeControl(flow.bytes);
    summary.push({ flow: flow.key, bytes: flow.bytes.length, frames: frames.map(frame => frame.header) });
    if (flow.destination !== bindAddress) continue;
    for (const frame of frames) {
      const login = extractLogin(frame.wire);
      if (login?.password) {
        await saveCredentials(login);
        console.log('Device credentials recovered from your app capture and saved privately.');
      }
    }
  }
  await Bun.write('.local/capture-summary.json', JSON.stringify(summary, null, 2));
  console.log(summary);
} else {
  console.log('Commands:\n  discover <device-or-broadcast-ip> [local-ip]\n  inspect-auth <device-ip> [port]\n  analyze-capture <pcap-file> <device-ip>\n  channels <device-ip>\n  serve <device-ip> <advertised-base-url>');
  process.exitCode = 1;
}
