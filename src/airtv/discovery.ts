import dgram from 'node:dgram';

// Sling discovery datagram, documented by GerryDazoo/Slinger's discovery code.
// AirTV compatibility must be established from real replies.
export function discoveryQuery(): Buffer {
  const query = Buffer.alloc(32);
  query.writeUInt16LE(0x0101, 0);
  query.writeUInt16LE(2, 4);
  return query;
}

export interface DiscoveredDevice {
  address: string;
  port: number;
  name: string;
  finderId: string;
  productBytes: string;
}

export function parseDiscoveryReply(data: Buffer, address: string): DiscoveredDevice {
  if (data.length !== 124) throw new Error(`Unknown discovery reply length: ${data.length}`);
  return {
    address,
    port: data.readUInt16LE(120),
    name: data.subarray(56, 120).toString('utf16le').replace(/\0.*$/s, ''),
    finderId: data.subarray(40, 56).toString('hex').toUpperCase(),
    productBytes: data.subarray(38, 40).toString('hex'),
  };
}

export async function discover(target: string, bindAddress = '0.0.0.0', timeoutMs = 3000) {
  const socket = dgram.createSocket('udp4');
  const replies: { address: string; data: Buffer }[] = [];
  return await new Promise<typeof replies>((resolve, reject) => {
    const timer = setTimeout(() => { socket.close(); resolve(replies); }, timeoutMs);
    socket.on('error', error => { clearTimeout(timer); socket.close(); reject(error); });
    socket.on('message', (data, peer) => replies.push({ address: peer.address, data }));
    socket.bind(0, bindAddress, () => {
      socket.setBroadcast(true);
      socket.send(discoveryQuery(), 5004, target);
    });
  });
}
