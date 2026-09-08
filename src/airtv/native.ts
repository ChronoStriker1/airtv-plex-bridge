import net from 'node:net';
import { INITIAL_KEY, tea, type TeaKey } from './tea';

export interface NativeHeader {
  messageType: number;
  sessionId: number;
  opcode: number;
  sequence: number;
  status: number;
  payloadLength: number;
  cipherMode: number;
}

export function parseHeader(data: Buffer): NativeHeader {
  if (data.length < 32) throw new Error('Truncated native header');
  return {
    messageType: data.readUInt16LE(0), sessionId: data.readUInt16LE(2),
    opcode: data.readUInt16LE(4), sequence: data.readUInt16LE(8),
    status: data.readUInt16LE(12), payloadLength: data.readUInt16LE(16),
    cipherMode: data.readUInt16LE(18),
  };
}

export function encodeCommand(opcode: number, payload: Buffer, options: {
  sessionId?: number; sequence?: number; cipherMode?: number; key?: TeaKey; messageType?: number;
} = {}): Buffer {
  if (payload.length > 65535) throw new Error('Native payload exceeds length field');
  const header = Buffer.alloc(32);
  header.writeUInt16LE(options.messageType ?? 0x0101, 0);
  header.writeUInt16LE(options.sessionId ?? 0, 2);
  header.writeUInt16LE(opcode, 4);
  header.writeUInt16LE(options.sequence ?? 1, 8);
  header.writeUInt16LE(payload.length, 16);
  header.writeUInt16LE(options.cipherMode ?? 0x2000, 18);
  if (options.cipherMode === 0x8000) {
    header.writeUInt16LE(payload.reduce((parity, value) => parity ^ value, 0), 24);
  }
  return Buffer.concat([header, tea(payload, options.key ?? INITIAL_KEY)]);
}

export function loginPayload(username: string, password: string): Buffer {
  const user = Buffer.from(username, 'utf16le');
  const secret = Buffer.from(password, 'utf16le');
  if (user.length > 32 || secret.length > 32) throw new Error('Legacy login fields allow at most 16 UTF-16 code units');
  const payload = Buffer.alloc(200);
  user.copy(payload, 4);
  secret.copy(payload, 36);
  return payload;
}

export class NativeFrameDecoder {
  private buffered = Buffer.alloc(0);
  push(data: Buffer): { header: NativeHeader; wire: Buffer }[] {
    this.buffered = Buffer.concat([this.buffered, data]);
    const frames = [];
    while (this.buffered.length >= 32) {
      const header = parseHeader(this.buffered);
      const size = 32 + header.payloadLength;
      if (this.buffered.length < size) break;
      frames.push({ header, wire: this.buffered.subarray(0, size) });
      this.buffered = this.buffered.subarray(size);
    }
    return frames;
  }
}

// One login attempt only. It never acquires a tuner, changes channels, or evicts
// another viewer. Successful inspection sessions are logged out immediately.
export async function inspectAuthentication(host: string, port: number, username: string, password: string) {
  const decoder = new NativeFrameDecoder();
  return await new Promise<{ header: NativeHeader; wire: Buffer }>((resolve, reject) => {
    const socket = net.createConnection({ host, port });
    const timer = setTimeout(() => {
      socket.destroy(); reject(new Error('No native authentication response within 5 seconds'));
    }, 5000);
    socket.on('error', error => { clearTimeout(timer); reject(error); });
    socket.on('connect', () => {
      socket.write('GET /stream.asf HTTP/1.1\r\nAccept: */*\r\nPragma: Sling-Connection-Type=Control, Session-Id=0\r\n\r\n');
      socket.write(encodeCommand(0x67, loginPayload(username, password)));
    });
    socket.on('data', (data: Buffer) => {
      const frame = decoder.push(data)[0];
      if (!frame) return;
      clearTimeout(timer);
      if (frame.header.status === 0) {
        socket.end(encodeCommand(0x68, Buffer.alloc(0), { sessionId: frame.header.sessionId, sequence: 2 }));
        const closeTimer = setTimeout(() => socket.destroy(), 1000);
        closeTimer.unref();
      } else socket.destroy();
      resolve(frame);
    });
    socket.on('end', () => { clearTimeout(timer); reject(new Error('Device closed the connection before a complete response')); });
  });
}
