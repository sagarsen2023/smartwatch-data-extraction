/**
 * UBJSON (Universal Binary JSON, big-endian) — the watch uses it for RPC arguments and app messages.
 * Byte arrays (`[$U#n`) decode to Uint8Array and Uint8Array encodes back to that form.
 */
import { bytesToUtf8, utf8ToBytes } from '@/ble/codec';

export type UbjValue = null | boolean | number | string | Uint8Array | UbjValue[] | { [key: string]: UbjValue };

const M = {
  objStart: 0x7b, // {
  objEnd: 0x7d, // }
  arrStart: 0x5b, // [
  arrEnd: 0x5d, // ]
  type: 0x24, // $
  count: 0x23, // #
  str: 0x53, // S
  char: 0x43, // C
  highPrec: 0x48, // H
  uint8: 0x55, // U
  int8: 0x69, // i
  int16: 0x49, // I
  int32: 0x6c, // l
  int64: 0x4c, // L
  float32: 0x64, // d
  float64: 0x44, // D
  true: 0x54, // T
  false: 0x46, // F
  null: 0x5a, // Z
  noop: 0x4e, // N
};

class Reader {
  private view: DataView;
  pos = 0;
  constructor(private bytes: Uint8Array) {
    this.view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  }
  get done() {
    return this.pos >= this.bytes.length;
  }
  byte(): number {
    if (this.pos >= this.bytes.length) throw new Error('UBJSON: unexpected end of data');
    return this.bytes[this.pos++];
  }
  peek(): number {
    return this.bytes[this.pos];
  }
  take(n: number): Uint8Array {
    if (this.pos + n > this.bytes.length) throw new Error('UBJSON: unexpected end of data');
    const out = this.bytes.subarray(this.pos, this.pos + n);
    this.pos += n;
    return out;
  }
  number(marker: number): number {
    const v = this.view;
    const p = this.pos;
    switch (marker) {
      case M.uint8:
        this.pos += 1;
        return v.getUint8(p);
      case M.int8:
        this.pos += 1;
        return v.getInt8(p);
      case M.int16:
        this.pos += 2;
        return v.getInt16(p);
      case M.int32:
        this.pos += 4;
        return v.getInt32(p);
      case M.int64:
        this.pos += 8;
        return v.getInt32(p) * 2 ** 32 + v.getUint32(p + 4);
      case M.float32:
        this.pos += 4;
        return v.getFloat32(p);
      case M.float64:
        this.pos += 8;
        return v.getFloat64(p);
      default:
        throw new Error(`UBJSON: expected a number, got marker 0x${marker.toString(16)}`);
    }
  }
  string(): string {
    const bytes = this.take(this.number(this.byte()));
    return bytesToUtf8(bytes) ?? String.fromCharCode(...bytes);
  }
}

function readValue(r: Reader, marker: number): UbjValue {
  switch (marker) {
    case M.null:
      return null;
    case M.true:
      return true;
    case M.false:
      return false;
    case M.str:
    case M.highPrec:
      return r.string();
    case M.char:
      return String.fromCharCode(r.byte());
    case M.arrStart:
      return readContainer(r, false);
    case M.objStart:
      return readContainer(r, true);
    default:
      return r.number(marker);
  }
}

function readContainer(r: Reader, isObject: boolean): UbjValue {
  let type: number | null = null;
  let count = -1;
  if (r.peek() === M.type) {
    r.byte();
    type = r.byte();
  }
  if (r.peek() === M.count) {
    r.byte();
    count = r.number(r.byte());
  }
  if (!isObject && type === M.uint8 && count >= 0) return r.take(count).slice();

  const next = () => readValue(r, type ?? r.byte());
  if (isObject) {
    const obj: { [key: string]: UbjValue } = {};
    for (let i = 0; count < 0 ? r.peek() !== M.objEnd : i < count; i++) {
      while (count < 0 && r.peek() === M.noop) r.byte();
      if (count < 0 && r.peek() === M.objEnd) break;
      const key = r.string();
      obj[key] = next();
    }
    if (count < 0) r.byte();
    return obj;
  }
  const arr: UbjValue[] = [];
  for (let i = 0; count < 0 ? r.peek() !== M.arrEnd : i < count; i++) {
    if (count < 0 && r.peek() === M.noop) {
      r.byte();
      continue;
    }
    arr.push(next());
  }
  if (count < 0) r.byte();
  return arr;
}

/** Decodes one UBJSON value; throws if the bytes are not UBJSON or have trailing data. */
export function decodeUbjson(bytes: Uint8Array): UbjValue {
  const r = new Reader(bytes);
  const value = readValue(r, r.byte());
  if (!r.done) throw new Error(`UBJSON: ${bytes.length - r.pos} trailing bytes`);
  return value;
}

class Writer {
  private chunks: number[] = [];
  byte(b: number) {
    this.chunks.push(b & 0xff);
  }
  bytes(b: ArrayLike<number>) {
    for (let i = 0; i < b.length; i++) this.chunks.push(b[i]);
  }
  /** Smallest integer type that holds n (the watch's own encoder does the same). */
  int(n: number) {
    if (n >= 0 && n <= 0xff) {
      this.byte(M.uint8);
      this.byte(n);
    } else if (n >= -0x80 && n < 0x80) {
      this.byte(M.int8);
      this.byte(n);
    } else if (n >= -0x8000 && n < 0x8000) {
      this.byte(M.int16);
      this.bytes([(n >> 8) & 0xff, n & 0xff]);
    } else if (n >= -0x80000000 && n < 0x80000000) {
      this.byte(M.int32);
      this.bytes([(n >>> 24) & 0xff, (n >>> 16) & 0xff, (n >>> 8) & 0xff, n & 0xff]);
    } else {
      this.byte(M.int64);
      const hi = Math.floor(n / 2 ** 32);
      const lo = n - hi * 2 ** 32;
      this.bytes([(hi >>> 24) & 0xff, (hi >>> 16) & 0xff, (hi >>> 8) & 0xff, hi & 0xff]);
      this.bytes([(lo >>> 24) & 0xff, (lo >>> 16) & 0xff, (lo >>> 8) & 0xff, lo & 0xff]);
    }
  }
  str(s: string) {
    const b = utf8ToBytes(s);
    this.int(b.length);
    this.bytes(b);
  }
  value(v: UbjValue) {
    if (v === null) this.byte(M.null);
    else if (v === true) this.byte(M.true);
    else if (v === false) this.byte(M.false);
    else if (typeof v === 'number') {
      if (Number.isInteger(v)) this.int(v);
      else {
        this.byte(M.float64);
        const buf = new DataView(new ArrayBuffer(8));
        buf.setFloat64(0, v);
        this.bytes(new Uint8Array(buf.buffer));
      }
    } else if (typeof v === 'string') {
      this.byte(M.str);
      this.str(v);
    } else if (v instanceof Uint8Array) {
      this.bytes([M.arrStart, M.type, M.uint8, M.count]);
      this.int(v.length);
      this.bytes(v);
    } else if (Array.isArray(v)) {
      this.byte(M.arrStart);
      v.forEach((item) => this.value(item));
      this.byte(M.arrEnd);
    } else {
      this.byte(M.objStart);
      for (const [k, item] of Object.entries(v)) {
        this.str(k);
        this.value(item);
      }
      this.byte(M.objEnd);
    }
  }
  result() {
    return new Uint8Array(this.chunks);
  }
}

export function encodeUbjson(value: UbjValue): Uint8Array {
  const w = new Writer();
  w.value(value);
  return w.result();
}

/** JSON-friendly copy of a decoded value: byte arrays become hex strings. */
export function ubjToJson(value: UbjValue): unknown {
  if (value instanceof Uint8Array) return `<${value.length} bytes>`;
  if (Array.isArray(value)) return value.map(ubjToJson);
  if (value && typeof value === 'object') {
    return Object.fromEntries(Object.entries(value).map(([k, v]) => [k, ubjToJson(v)]));
  }
  return value;
}
