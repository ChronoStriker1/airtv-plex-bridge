import type { TeaKey } from './tea';

/** Sling's session key transform operates on bits in least-significant-bit order. */
export function deriveSessionKey(sessionId: number, random: Buffer, challenge: Buffer): TeaKey {
  if (random.length !== 16 || challenge.length !== 16) throw new Error('Session key seeds must be 16 bytes');
  const mix = (seed: Buffer, a: number, b: number) => {
    let bits = Array.from({ length: 128 }, (_, i) => (seed[i >>> 3]! >>> (i & 7)) & 1);
    const result = Array<number>(128).fill(0);
    for (let round = 1; round <= 16; round++) {
      const shift = ((round * (((sessionId >>> (round - 1)) & 1) ? b : a)) + 128) % 128;
      bits = bits.slice(shift).concat(bits.slice(0, shift));
      for (let i = 0; i < 128; i++) {
        if (i < 16) bits[i] = bits[i]! ^ ((sessionId >>> i) & 1);
        result[i] = result[i]! ^ bits[i]!;
      }
    }
    return result;
  };
  const first = mix(random, 2, 3);
  const second = mix(challenge, -1, -4);
  const bytes = Buffer.alloc(16);
  for (let i = 0; i < 128; i++) bytes[i >>> 3] = bytes[i >>> 3]! | ((first[i]! ^ second[i]!) << (i & 7));
  return [bytes.readUInt32LE(0), bytes.readUInt32LE(4), bytes.readUInt32LE(8), bytes.readUInt32LE(12)];
}
