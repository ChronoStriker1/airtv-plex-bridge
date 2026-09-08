export type TeaKey = readonly [number, number, number, number];
export const INITIAL_KEY: TeaKey = [0xbcdeaaaa, 0x87fbbbba, 0x7ccccffa, 0xddddaabc];

// TEA's 32 rounds, with the little-endian words used by the Sling protocol.
// Algorithm: Wheeler and Needham, UCAM-CL-TR-355 (1994).
export function tea(data: Buffer, key: TeaKey, decrypt = false): Buffer {
  if (data.length % 8 !== 0) throw new Error('TEA data must contain complete 8-byte blocks');
  const output = Buffer.alloc(data.length);
  for (let offset = 0; offset < data.length; offset += 8) {
    let left = data.readUInt32LE(offset);
    let right = data.readUInt32LE(offset + 4);
    let sum = decrypt ? 0xc6ef3720 : 0;
    const mix = (word: number, a: number, b: number) =>
      (((word << 4) + a) ^ (word + sum) ^ ((word >>> 5) + b));
    for (let round = 0; round < 32; round++) {
      if (decrypt) {
        right = (right - mix(left, key[2], key[3])) >>> 0;
        left = (left - mix(right, key[0], key[1])) >>> 0;
        sum = (sum - 0x9e3779b9) >>> 0;
      } else {
        sum = (sum + 0x9e3779b9) >>> 0;
        left = (left + mix(right, key[0], key[1])) >>> 0;
        right = (right + mix(left, key[2], key[3])) >>> 0;
      }
    }
    output.writeUInt32LE(left, offset);
    output.writeUInt32LE(right, offset + 4);
  }
  return output;
}
