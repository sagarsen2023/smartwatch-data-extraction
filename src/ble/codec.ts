/**
 * Byte-level helpers for BLE payloads. ble-plx exchanges every value as Base64,
 * so everything here converts between Base64, raw bytes, hex and UTF-8.
 */

const B64_ALPHABET = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789+/';
const B64_LOOKUP = new Uint8Array(256);
for (let i = 0; i < B64_ALPHABET.length; i++) {
  B64_LOOKUP[B64_ALPHABET.charCodeAt(i)] = i;
}

export function base64ToBytes(base64: string): Uint8Array {
  const clean = base64.replace(/[^A-Za-z0-9+/]/g, '');
  const outLength = Math.floor((clean.length * 3) / 4);
  const out = new Uint8Array(outLength);
  let o = 0;
  for (let i = 0; i < clean.length; i += 4) {
    const n =
      (B64_LOOKUP[clean.charCodeAt(i)] << 18) |
      ((B64_LOOKUP[clean.charCodeAt(i + 1)] ?? 0) << 12) |
      ((B64_LOOKUP[clean.charCodeAt(i + 2)] ?? 0) << 6) |
      (B64_LOOKUP[clean.charCodeAt(i + 3)] ?? 0);
    if (o < outLength) out[o++] = (n >> 16) & 0xff;
    if (o < outLength) out[o++] = (n >> 8) & 0xff;
    if (o < outLength) out[o++] = n & 0xff;
  }
  return out;
}

export function bytesToBase64(bytes: Uint8Array): string {
  let out = '';
  for (let i = 0; i < bytes.length; i += 3) {
    const n = (bytes[i] << 16) | ((bytes[i + 1] ?? 0) << 8) | (bytes[i + 2] ?? 0);
    out += B64_ALPHABET[(n >> 18) & 63] + B64_ALPHABET[(n >> 12) & 63];
    out += i + 1 < bytes.length ? B64_ALPHABET[(n >> 6) & 63] : '=';
    out += i + 2 < bytes.length ? B64_ALPHABET[n & 63] : '=';
  }
  return out;
}

export function bytesToHex(bytes: Uint8Array, separator = ' '): string {
  return Array.from(bytes, (b) => b.toString(16).padStart(2, '0')).join(separator);
}

/** Accepts "0A FF 12", "0x0aff12", "0a:ff:12" etc. Returns null when the input is not valid hex. */
export function hexToBytes(hex: string): Uint8Array | null {
  const clean = hex.replace(/0x/gi, '').replace(/[\s:,-]/g, '');
  if (clean.length % 2 !== 0 || /[^0-9a-f]/i.test(clean)) return null;
  const out = new Uint8Array(clean.length / 2);
  for (let i = 0; i < out.length; i++) {
    out[i] = parseInt(clean.substr(i * 2, 2), 16);
  }
  return out;
}

export function utf8ToBytes(text: string): Uint8Array {
  const encoded = encodeURIComponent(text);
  const bytes: number[] = [];
  for (let i = 0; i < encoded.length; i++) {
    if (encoded[i] === '%') {
      bytes.push(parseInt(encoded.substr(i + 1, 2), 16));
      i += 2;
    } else {
      bytes.push(encoded.charCodeAt(i));
    }
  }
  return new Uint8Array(bytes);
}

/** Returns null when the bytes are not valid UTF-8. */
export function bytesToUtf8(bytes: Uint8Array): string | null {
  try {
    return decodeURIComponent(Array.from(bytes, (b) => '%' + b.toString(16).padStart(2, '0')).join(''));
  } catch {
    return null;
  }
}

/** Printable ASCII view, with non-printable bytes shown as "." (like a hex dump). */
export function bytesToAscii(bytes: Uint8Array): string {
  return Array.from(bytes, (b) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.')).join('');
}

export function isMostlyPrintable(bytes: Uint8Array): boolean {
  if (bytes.length === 0) return false;
  let printable = 0;
  for (const b of bytes) if ((b >= 0x20 && b < 0x7f) || b === 0x0a || b === 0x0d) printable++;
  return printable / bytes.length > 0.85;
}

export function readUint16LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8);
}

export function readInt16LE(bytes: Uint8Array, offset: number): number {
  const v = readUint16LE(bytes, offset);
  return v & 0x8000 ? v - 0x10000 : v;
}

export function readUint32LE(bytes: Uint8Array, offset: number): number {
  return (
    (bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16)) + bytes[offset + 3] * 0x1000000
  );
}

export function readInt32LE(bytes: Uint8Array, offset: number): number {
  return bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16) | (bytes[offset + 3] << 24);
}

export function readFloat32LE(bytes: Uint8Array, offset: number): number {
  return new DataView(bytes.buffer, bytes.byteOffset + offset, 4).getFloat32(0, true);
}

/** IEEE-11073 32-bit FLOAT (used by Health Thermometer, Weight Scale, etc.). */
export function readSFloat32(bytes: Uint8Array, offset: number): number {
  let mantissa = bytes[offset] | (bytes[offset + 1] << 8) | (bytes[offset + 2] << 16);
  if (mantissa & 0x800000) mantissa -= 0x1000000;
  const exponent = (bytes[offset + 3] << 24) >> 24;
  return mantissa * Math.pow(10, exponent);
}

export type ValueFormat = 'hex' | 'utf8' | 'base64';

/** Convert user input in the given format to the Base64 string ble-plx expects. */
export function encodeInput(value: string, format: ValueFormat): string | null {
  switch (format) {
    case 'hex': {
      const bytes = hexToBytes(value);
      return bytes ? bytesToBase64(bytes) : null;
    }
    case 'utf8':
      return bytesToBase64(utf8ToBytes(value));
    case 'base64':
      return /^[A-Za-z0-9+/]*={0,2}$/.test(value.trim()) ? value.trim() : null;
  }
}

/** Numeric interpretations of a payload, useful when reverse-engineering an unknown characteristic. */
export function numericViews(bytes: Uint8Array): string[] {
  const views: string[] = [];
  if (bytes.length === 1) views.push(`u8=${bytes[0]}`, `i8=${(bytes[0] << 24) >> 24}`);
  if (bytes.length === 2) views.push(`u16le=${readUint16LE(bytes, 0)}`, `i16le=${readInt16LE(bytes, 0)}`);
  if (bytes.length === 4) {
    views.push(
      `u32le=${readUint32LE(bytes, 0)}`,
      `i32le=${readInt32LE(bytes, 0)}`,
      `f32le=${readFloat32LE(bytes, 0).toPrecision(6)}`,
    );
  }
  return views;
}
