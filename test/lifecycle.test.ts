import { expect, test } from 'bun:test';
import net from 'node:net';
import { openTuner } from '../src/airtv/tuner';
import { encodeCommand, NativeFrameDecoder } from '../src/airtv/native';
import { INITIAL_KEY, tea, type TeaKey } from '../src/airtv/tea';
import { deriveSessionKey } from '../src/airtv/session-key';

test('disconnect waits for stream-stop acknowledgement before logout, including repeated close', async () => {
  const operations: string[] = [];
  const sockets = new Set<net.Socket>();
  const server = net.createServer(socket => {
    sockets.add(socket); socket.once('close', () => sockets.delete(socket));
    let prelude = Buffer.alloc(0), connected = false, media = false;
    let key: TeaKey = INITIAL_KEY;
    const decoder = new NativeFrameDecoder();
    socket.on('data', (chunk: Buffer) => {
      if (!connected) {
        prelude = Buffer.concat([prelude, chunk]);
        const end = prelude.indexOf('\r\n\r\n');
        if (end < 0) return;
        media = prelude.subarray(0, end).includes('Sling-Connection-Type=Stream');
        chunk = prelude.subarray(end + 4); connected = true;
      }
      if (media) { socket.write(Buffer.alloc(188, 0x47)); return; }
      for (const { header, wire } of decoder.push(chunk)) {
        const payload = tea(wire.subarray(32), key, true);
        let response = Buffer.alloc(0);
        const replyKey = key;
        if (header.opcode === 0x67) response = Buffer.alloc(160);
        if (header.opcode === 0xc6) {
          response = Buffer.alloc(16, 0x57);
          key = deriveSessionKey(123, payload.subarray(4, 20), response);
        }
        const action = header.opcode === 0x7e ? payload.readUInt32LE() : undefined;
        operations.push(action ? `stream:${action}` : `opcode:${header.opcode}`);
        const reply = encodeCommand(header.opcode, response, { sessionId: 123, sequence: header.sequence, cipherMode: header.cipherMode, key: replyKey });
        if (action === 3) setTimeout(() => { operations.push('stop-ack'); socket.write(reply); }, 40);
        else socket.write(reply);
      }
    });
  });
  await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve));
  const address = server.address();
  if (!address || typeof address === 'string') throw new Error('Missing test port');
  try {
    const controller = new AbortController();
    const tuner = await openTuner({ host: '127.0.0.1', port: address.port, credentials: { username: 'test', password: 'test' } }, '11.1', controller.signal);
    tuner.stream.resume();
    controller.abort();
    await Promise.all([tuner.close(), tuner.close()]);
    expect(operations.filter(op => op === 'stream:3')).toHaveLength(1);
    expect(operations.slice(-3)).toEqual(['stream:3', 'stop-ack', 'opcode:104']);
    expect(tuner.stream.destroyed).toBe(true);
  } finally {
    for (const socket of sockets) socket.destroy();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }
});
