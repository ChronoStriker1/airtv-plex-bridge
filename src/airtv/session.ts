import net from 'node:net';
import { randomBytes } from 'node:crypto';
import { encodeCommand, loginPayload, NativeFrameDecoder, type NativeHeader } from './native';
import { INITIAL_KEY, tea, type TeaKey } from './tea';
import { deriveSessionKey } from './session-key';

export interface Reply { header: NativeHeader; payload: Buffer }
export class AirTvCommandError extends Error {
  constructor(readonly header: NativeHeader) { super(`AirTV command 0x${header.opcode.toString(16)} returned status ${header.status}`); }
}

export class AirTvSession {
  private key: TeaKey = INITIAL_KEY;
  private mode = 0x2000;
  private sequence = 0;
  sessionId = 0;
  private readonly disconnected = new AbortController();
  get signal() { return this.disconnected.signal; }
  private readonly pending = new Map<number, { resolve: (reply: Reply) => void; reject: (error: Error) => void; timer: ReturnType<typeof setTimeout> }>();
  private constructor(private readonly socket: net.Socket) {
    const decoder = new NativeFrameDecoder();
    socket.on('data', (data: Buffer) => {
      try {
        for (const frame of decoder.push(data)) {
          const request = this.pending.get(frame.header.sequence);
          if (!request) continue;
          const payload = frame.header.cipherMode === 0x1000 ? frame.wire.subarray(32) : tea(frame.wire.subarray(32), this.key, true);
          if (frame.header.cipherMode === 0x8000 && payload.reduce((p, b) => p ^ b, 0) !== frame.wire.readUInt16LE(24)) throw new Error('AirTV response parity mismatch');
          clearTimeout(request.timer);
          this.pending.delete(frame.header.sequence);
          request.resolve({ header: frame.header, payload });
        }
      } catch (error) { this.fail(error instanceof Error ? error : new Error(String(error))); socket.destroy(); }
    });
    socket.on('error', error => this.fail(error));
    socket.on('close', () => this.fail(new Error('AirTV control connection closed')));
  }
  private fail(error: Error) {
    this.disconnected.abort(error);
    for (const request of this.pending.values()) { clearTimeout(request.timer); request.reject(error); }
    this.pending.clear();
  }
  static async connect(host: string, credentials: { username: string; password: string }, port = 5401) {
    const socket = net.createConnection({ host, port });
    const session = new AirTvSession(socket);
    try {
      await new Promise<void>((resolve, reject) => {
        const timer = setTimeout(() => { socket.destroy(); reject(new Error('AirTV connection timed out')); }, 5000);
        socket.once('connect', () => { clearTimeout(timer); resolve(); });
        socket.once('error', error => { clearTimeout(timer); reject(error); });
      });
      socket.write('GET /stream.asf HTTP/1.1\r\nAccept: */*\r\nPragma: Sling-Connection-Type=Control, Session-Id=0\r\n\r\n');
      const identity = loginPayload(credentials.username, credentials.password);
      identity.writeUInt32LE(1);
      Buffer.from('AirTV Plex Bridge', 'utf16le').copy(identity, 68);
      const login = await session.command(0x67, identity);
      session.sessionId = login.header.sessionId;
      const random = randomBytes(16);
      const exchange = Buffer.alloc(56); exchange.writeUInt32LE(1); random.copy(exchange, 4);
      const response = await session.command(0xc6, exchange);
      session.key = deriveSessionKey(session.sessionId, random, response.payload.subarray(0, 16));
      session.mode = 0x8000;
      return session;
    } catch (error) { socket.destroy(); throw error; }
  }
  async command(opcode: number, payload: Buffer = Buffer.alloc(0), timeoutMs = 10000): Promise<Reply> {
    if (this.socket.destroyed) throw new Error('AirTV control connection closed');
    const sequence = this.sequence = (this.sequence % 65535) + 1;
    const response = await new Promise<Reply>((resolve, reject) => {
      const timer = setTimeout(() => { this.pending.delete(sequence); reject(new Error(`AirTV command 0x${opcode.toString(16)} timed out`)); }, timeoutMs);
      this.pending.set(sequence, { resolve, reject, timer });
      this.socket.write(encodeCommand(opcode, payload, { sessionId: this.sessionId, sequence, cipherMode: this.mode, key: this.key, messageType: this.sessionId ? 0x0201 : 0x0101 }));
    });
    if (response.header.opcode !== opcode) throw new Error('AirTV response opcode mismatch');
    if (response.header.status) throw new AirTvCommandError(response.header);
    return response;
  }
  keepalive() {
    this.socket.write(encodeCommand(0x66, Buffer.alloc(0), { sessionId: this.sessionId, sequence: this.sequence = (this.sequence % 65535) + 1, cipherMode: this.mode, key: this.key, messageType: 0x0201 }));
  }
  async close() {
    try { if (!this.socket.destroyed) await this.command(0x68, Buffer.alloc(0), 2000); } finally { this.socket.destroy(); }
  }
}
