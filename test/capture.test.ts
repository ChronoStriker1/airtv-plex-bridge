import { expect, test } from 'bun:test';
import { decodeControl, extractLogin, readPcap, reassemble, type TcpPacket } from '../src/airtv/capture';
import { encodeCommand, loginPayload } from '../src/airtv/native';

const packet = (sequence: number, data: string, syn = false): TcpPacket => ({
  source: '192.0.2.1', destination: '192.0.2.2', sourcePort: 30000, destinationPort: 5401,
  sequence, data: Buffer.from(data), syn,
});

test('TCP reassembly handles overlap, retransmission, reordering and sequence wrap', () => {
  const packets = [packet(0xfffffffd, '', true), packet(0, 'cdef'), packet(0xfffffffe, 'abc'), packet(0, 'cdef')];
  expect(reassemble(packets)[0]?.bytes.toString()).toBe('abcdef');
  expect(() => reassemble([packet(10, '', true), packet(14, 'gap')])).toThrow('TCP gap');
});

test('control login can be recovered without exposing it in summaries', () => {
  const frame = encodeCommand(0x67, loginPayload('admin', 'test-only-secret'));
  const frames = decodeControl(Buffer.concat([
    Buffer.from('GET /stream.asf HTTP/1.1\r\nPragma: Sling-Connection-Type=Control, Session-Id=0\r\n\r\n'), frame,
  ]));
  expect(extractLogin(frames[0]!.wire)).toEqual({ username: 'admin', password: 'test-only-secret' });
  expect(decodeControl(Buffer.from('GET /stream.asf HTTP/1.1\r\nPragma: Sling-Connection-Type=Stream\r\n\r\nmedia'))).toEqual([]);
});

test('unsupported and truncated captures fail explicitly', () => {
  expect(() => readPcap(Buffer.alloc(23))).toThrow('Truncated');
  expect(() => readPcap(Buffer.alloc(24))).toThrow('Expected classic PCAP');
  const pcap = Buffer.alloc(40);
  pcap.writeUInt32LE(0xa1b2c3d4, 0);
  pcap.writeUInt32LE(101, 20);
  pcap.writeUInt32LE(100, 32);
  expect(() => readPcap(pcap)).toThrow('Truncated PCAP record');
});

test('classic raw-IP PCAP preserves a complete native login through the analysis pipeline', () => {
  const wire = Buffer.concat([
    Buffer.from('GET /stream.asf HTTP/1.1\r\nPragma: Sling-Connection-Type=Control, Session-Id=0\r\n\r\n'),
    encodeCommand(0x67, loginPayload('admin', 'test-only-secret')),
  ]);
  const ip = Buffer.alloc(40 + wire.length);
  ip[0] = 0x45;
  ip.writeUInt16BE(ip.length, 2);
  ip[9] = 6;
  Buffer.from([192, 0, 2, 1, 192, 0, 2, 2]).copy(ip, 12);
  ip.writeUInt16BE(30000, 20);
  ip.writeUInt16BE(5401, 22);
  ip.writeUInt32BE(1234, 24);
  ip[32] = 0x50;
  ip[33] = 0x18;
  wire.copy(ip, 40);
  const pcap = Buffer.alloc(40);
  pcap.writeUInt32LE(0xa1b2c3d4, 0);
  pcap.writeUInt16LE(2, 4);
  pcap.writeUInt16LE(4, 6);
  pcap.writeUInt32LE(65535, 16);
  pcap.writeUInt32LE(101, 20);
  pcap.writeUInt32LE(ip.length, 32);
  pcap.writeUInt32LE(ip.length, 36);
  const flows = reassemble(readPcap(Buffer.concat([pcap, ip])));
  expect(flows).toHaveLength(1);
  expect(extractLogin(decodeControl(flows[0]!.bytes)[0]!.wire)?.password).toBe('test-only-secret');
});
