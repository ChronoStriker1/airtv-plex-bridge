import dgram from 'node:dgram';

export function crc32(data: Buffer) {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc ^= byte;
    for (let bit = 0; bit < 8; bit++) crc = (crc >>> 1) ^ ((crc & 1) ? 0xedb88320 : 0);
  }
  return (crc ^ 0xffffffff) >>> 0;
}
export function deviceId(seed: number) {
  const lookup = [10, 5, 15, 6, 7, 12, 1, 11, 9, 2, 8, 13, 4, 3, 14, 0];
  const id = seed & 0xfffffff0;
  let checksum = 0;
  for (let shift = 4; shift <= 28; shift += 4) checksum ^= shift % 8 ? lookup[(id >>> shift) & 15]! : (id >>> shift) & 15;
  return ((id | checksum) >>> 0).toString(16).toUpperCase().padStart(8, '0');
}
function tlv(tag: number, value: Buffer) {
  const length = value.length < 128 ? Buffer.from([value.length]) : Buffer.from([(value.length & 127) | 128, value.length >>> 7]);
  return Buffer.concat([Buffer.from([tag]), length, value]);
}
export function discoveryReply(id: string, baseUrl: string, tuners: number) {
  const identity = Buffer.alloc(4); identity.writeUInt32BE(Number.parseInt(id, 16));
  const payload = Buffer.concat([tlv(1, Buffer.from([0, 0, 0, 1])), tlv(2, identity), tlv(0x10, Buffer.from([tuners])), tlv(0x2a, Buffer.from(baseUrl)), tlv(0x27, Buffer.from(`${baseUrl}/lineup.json`))]);
  const packet = Buffer.alloc(8 + payload.length); packet.writeUInt16BE(3); packet.writeUInt16BE(payload.length, 2); payload.copy(packet, 4); packet.writeUInt32LE(crc32(packet.subarray(0, -4)), packet.length - 4);
  return packet;
}
export async function listenDiscovery(id: string, baseUrl: string, tuners: number) {
  const socket = dgram.createSocket({ type: 'udp4', reuseAddr: true });
  const reply = discoveryReply(id, baseUrl, tuners);
  socket.on('message', (packet, remote) => {
    if (packet.length < 8 || packet.readUInt16BE(0) !== 2 || packet.readUInt16BE(2) !== packet.length - 8 || crc32(packet.subarray(0, -4)) !== packet.readUInt32LE(packet.length - 4)) return;
    for (let i = 4; i < packet.length - 4;) {
      const tag = packet[i++]!; let length = packet[i++]!;
      if (length & 128) length = (length & 127) | (packet[i++]! << 7);
      if (i + length > packet.length - 4) return;
      if ((tag === 1 || tag === 2) && length === 4) {
        const value = packet.readUInt32BE(i);
        if (value !== 0xffffffff && value !== (tag === 1 ? 1 : Number.parseInt(id, 16))) return;
      }
      i += length;
    }
    socket.send(reply, remote.port, remote.address);
  });
  await new Promise<void>((resolve, reject) => { socket.once('error', reject); socket.bind(65001, '0.0.0.0', resolve); });
  socket.on('error', error => console.error(`Discovery: ${error.message}`));
  return socket;
}
