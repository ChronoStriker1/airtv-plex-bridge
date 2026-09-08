import { describe, expect, test } from 'bun:test';
import { tea, INITIAL_KEY } from '../src/airtv/tea';
import { encodeCommand, loginPayload, NativeFrameDecoder, parseHeader } from '../src/airtv/native';
import { parseDiscoveryReply } from '../src/airtv/discovery';

describe('native protocol', () => {
  test('standard TEA zero vector in little-endian word order', () => {
    expect(tea(Buffer.alloc(8), [0, 0, 0, 0]).toString('hex')).toBe('0a3aea4140a9ba94');
    expect(tea(Buffer.from('0a3aea4140a9ba94', 'hex'), [0, 0, 0, 0], true)).toEqual(Buffer.alloc(8));
  });
  test('login payload round trip preserves Unicode and rejects truncation', () => {
    const payload = loginPayload('admin', 'päss123');
    expect(tea(tea(payload, INITIAL_KEY), INITIAL_KEY, true)).toEqual(payload);
    expect(payload.subarray(36, 50).toString('utf16le')).toBe('päss123');
    expect(() => loginPayload('admin', '12345678901234567')).toThrow();
  });
  test('TCP fragmentation and coalescing preserve complete frames', () => {
    const frame = encodeCommand(0x67, loginPayload('admin', ''));
    const decoder = new NativeFrameDecoder();
    expect(decoder.push(frame.subarray(0, 7))).toHaveLength(0);
    expect(decoder.push(frame.subarray(7, 100))).toHaveLength(0);
    const results = decoder.push(Buffer.concat([frame.subarray(100), frame]));
    expect(results).toHaveLength(2);
    expect(results[0]?.wire).toEqual(frame);
    expect(parseHeader(frame).payloadLength).toBe(200);
  });
  test('truncated discovery replies are rejected', () => {
    expect(() => parseDiscoveryReply(Buffer.alloc(123), '127.0.0.1')).toThrow();
  });
});
