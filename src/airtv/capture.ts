import { parseHeader, NativeFrameDecoder } from './native';
import { INITIAL_KEY, tea } from './tea';

export interface TcpPacket {
  source: string;
  destination: string;
  sourcePort: number;
  destinationPort: number;
  sequence: number;
  syn: boolean;
  data: Buffer;
}

/** Read classic PCAP files; unsupported formats fail instead of yielding an empty analysis. */
export function readPcap(data: Buffer): TcpPacket[] {
  if (data.length < 24) throw new Error('Truncated PCAP header');
  const magic = data.subarray(0, 4).toString('hex');
  const little = ['d4c3b2a1', '4d3cb2a1'].includes(magic);
  if (!little && !['a1b2c3d4', 'a1b23c4d'].includes(magic)) throw new Error('Expected classic PCAP, not PCAPNG');
  const u32 = (offset: number) => little ? data.readUInt32LE(offset) : data.readUInt32BE(offset);
  const linkType = u32(20) & 0xffff;
  if (![1, 101, 113, 228].includes(linkType)) throw new Error(`Unsupported PCAP link type ${linkType}`);
  const packets: TcpPacket[] = [];
  for (let offset = 24; offset < data.length;) {
    if (offset + 16 > data.length) throw new Error('Truncated PCAP record header');
    const length = u32(offset + 8);
    offset += 16;
    if (offset + length > data.length) throw new Error('Truncated PCAP record data');
    const packet = data.subarray(offset, offset + length);
    offset += length;
    let ipOffset = 0;
    if (linkType === 1) {
      if (packet.length < 14) continue;
      let etherType = packet.readUInt16BE(12);
      ipOffset = 14;
      while (etherType === 0x8100 || etherType === 0x88a8) {
        if (packet.length < ipOffset + 4) throw new Error('Truncated VLAN tag');
        etherType = packet.readUInt16BE(ipOffset + 2);
        ipOffset += 4;
      }
      if (etherType !== 0x0800) continue;
    } else if (linkType === 113) {
      if (packet.length < 16 || packet.readUInt16BE(14) !== 0x0800) continue;
      ipOffset = 16;
    }
    const ip = packet.subarray(ipOffset);
    if (ip.length < 20 || (ip[0]! >>> 4) !== 4 || ip[9] !== 6) continue;
    const ipHeaderLength = (ip[0]! & 15) * 4;
    const totalLength = ip.readUInt16BE(2);
    if (ipHeaderLength < 20 || totalLength > ip.length || totalLength < ipHeaderLength + 20) throw new Error('Truncated or invalid IPv4 TCP packet');
    if (ip.readUInt16BE(6) & 0x3fff) throw new Error('Fragmented IPv4 requires IP reassembly before analysis');
    const tcp = ip.subarray(ipHeaderLength, totalLength);
    const tcpHeaderLength = (tcp[12]! >>> 4) * 4;
    if (tcpHeaderLength < 20 || tcpHeaderLength > tcp.length) throw new Error('Invalid TCP header length');
    packets.push({
      source: [...ip.subarray(12, 16)].join('.'), destination: [...ip.subarray(16, 20)].join('.'),
      sourcePort: tcp.readUInt16BE(0), destinationPort: tcp.readUInt16BE(2),
      sequence: tcp.readUInt32BE(4), syn: (tcp[13]! & 2) !== 0,
      data: tcp.subarray(tcpHeaderLength),
    });
  }
  return packets;
}

export interface CapturedFlow {
  key: string;
  source: string;
  destination: string;
  destinationPort: number;
  bytes: Buffer;
}

export function reassemble(packets: TcpPacket[]): CapturedFlow[] {
  const groups = new Map<string, TcpPacket[]>();
  for (const packet of packets) {
    if (!packet.data.length && !packet.syn) continue;
    const key = `${packet.source}:${packet.sourcePort}>${packet.destination}:${packet.destinationPort}`;
    const group = groups.get(key) ?? [];
    group.push(packet);
    groups.set(key, group);
  }
  const flows: CapturedFlow[] = [];
  for (const [key, group] of groups) {
    const first = group.find(packet => packet.syn) ?? group[0]!;
    const start = (first.sequence + (first.syn ? 1 : 0)) >>> 0;
    const segments = group.filter(packet => packet.data.length).map(packet => ({
      offset: (packet.sequence + (packet.syn ? 1 : 0) - start) >>> 0, data: packet.data,
    })).sort((a, b) => a.offset - b.offset);
    const chunks: Buffer[] = [];
    let consumed = 0;
    for (const segment of segments) {
      if (segment.offset > consumed) throw new Error(`TCP gap in ${key} at ${consumed}`);
      const overlap = consumed - segment.offset;
      if (overlap < segment.data.length) {
        chunks.push(segment.data.subarray(overlap));
        consumed += segment.data.length - overlap;
      }
    }
    if (chunks.length) flows.push({ key, source: first.source, destination: first.destination,
      destinationPort: first.destinationPort, bytes: Buffer.concat(chunks) });
  }
  return flows;
}

export function decodeControl(bytes: Buffer) {
  let prelude = '';
  if (bytes.subarray(0, 4).toString() === 'GET ') {
    const boundary = bytes.indexOf('\r\n\r\n');
    if (boundary < 0) throw new Error('Truncated Sling HTTP prelude');
    prelude = bytes.subarray(0, boundary).toString('ascii');
    bytes = bytes.subarray(boundary + 4);
  }
  // A stream session contains media after its prelude, not native control frames.
  if (prelude && !prelude.includes('Sling-Connection-Type=Control')) return [];
  if (bytes.length < 32 || parseHeader(bytes).messageType !== 0x0101) return [];
  return new NativeFrameDecoder().push(bytes);
}

export function extractLogin(wire: Buffer) {
  const header = parseHeader(wire);
  if (header.opcode !== 0x67 || header.cipherMode !== 0x2000 || header.payloadLength !== 200) return undefined;
  if (wire.length !== 232) throw new Error('Truncated login frame');
  const payload = tea(wire.subarray(32), INITIAL_KEY, true);
  const readField = (offset: number) => payload.subarray(offset, offset + 32).toString('utf16le').replace(/\0.*$/s, '');
  return { username: readField(4), password: readField(36) };
}
