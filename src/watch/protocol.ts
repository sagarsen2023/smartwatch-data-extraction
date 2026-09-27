/**
 * Wire protocol of the watch's Classic Bluetooth serial (SPP) data channel, reverse-engineered from an HCI
 * capture of NoiseFit <-> "Pro 6 Max Calling" traffic. The watch runs RT-Thread and exposes an RPC layer:
 *
 *   fc | len u16 BE (whole frame) | seq | 00 01 | src | dst | rid | kind | body... | crc16 BE | cf
 *
 * - seq: per-sender frame counter. src/dst: 0 = phone, 1 = watch.
 * - kind 0x10 = request, body = method name, NUL, 0x01, arguments (JSON text, UBJSON or FFI args).
 * - kind 0x40 = response to the request with the same rid.
 * - crc: CRC-16/MODBUS over every byte between the leading 0xfc and the crc itself.
 *
 * Watch apps talk to the phone through `msg_send_ubjson` requests and the phone answers through
 * `msg_recv_ubjson`; the inner message is JSON `{"intent": <code>, "data": {...}, "taskId": n}`.
 */
import { bytesToHex, bytesToUtf8, isMostlyPrintable, utf8ToBytes } from '@/ble/codec';

import { decodeUbjson, encodeUbjson, ubjToJson, type UbjValue } from './ubjson';

export const FRAME_START = 0xfc;
export const FRAME_END = 0xcf;
export const KIND_REQUEST = 0x10;
export const KIND_RESPONSE = 0x40;
export const NODE_PHONE = 0;
export const NODE_WATCH = 1;
const HEADER_LEN = 10;
const MIN_FRAME = HEADER_LEN + 3;

/** `_link_up2` protocol version NoiseFit announces (0x10400). */
export const LINK_VERSION = 66560;

export interface Frame {
  seq: number;
  src: number;
  dst: number;
  rid: number;
  kind: number;
  /** Request method; undefined for responses. */
  method?: string;
  /** Request arguments or response body. */
  payload: Uint8Array;
  raw: Uint8Array;
}

export function crc16Modbus(bytes: Uint8Array, start = 0, end = bytes.length): number {
  let crc = 0xffff;
  for (let i = start; i < end; i++) {
    crc ^= bytes[i];
    for (let b = 0; b < 8; b++) crc = crc & 1 ? (crc >>> 1) ^ 0xa001 : crc >>> 1;
  }
  return crc;
}

export function encodeFrame(f: { seq: number; src: number; dst: number; rid: number; kind: number; body: Uint8Array }): Uint8Array {
  const len = HEADER_LEN + f.body.length + 3;
  const out = new Uint8Array(len);
  out.set([FRAME_START, len >> 8, len & 0xff, f.seq & 0xff, 0x00, 0x01, f.src, f.dst, f.rid & 0xff, f.kind]);
  out.set(f.body, HEADER_LEN);
  const crc = crc16Modbus(out, 1, len - 3);
  out[len - 3] = crc >> 8;
  out[len - 2] = crc & 0xff;
  out[len - 1] = FRAME_END;
  return out;
}

export function requestBody(method: string, args: Uint8Array): Uint8Array {
  const name = utf8ToBytes(method);
  const out = new Uint8Array(name.length + 2 + args.length);
  out.set(name);
  out[name.length] = 0;
  out[name.length + 1] = 0x01;
  out.set(args, name.length + 2);
  return out;
}

function parseFrame(raw: Uint8Array): Frame {
  const kind = raw[9];
  const body = raw.subarray(HEADER_LEN, raw.length - 3);
  let method: string | undefined;
  let payload = body;
  if (kind === KIND_REQUEST) {
    const nul = body.indexOf(0);
    if (nul >= 0) {
      method = bytesToUtf8(body.subarray(0, nul)) ?? '?';
      payload = body.subarray(nul + 2); // skip NUL and the 0x01 flag
    }
  }
  return { seq: raw[3], src: raw[6], dst: raw[7], rid: raw[8], kind, method, payload, raw };
}

/**
 * Reassembles frames from the SPP byte stream (RFCOMM chunks do not follow frame boundaries) and skips
 * garbage until the next valid, CRC-checked frame.
 */
export class FrameReader {
  private buf = new Uint8Array(0);
  droppedBytes = 0;

  push(chunk: Uint8Array): Frame[] {
    const merged = new Uint8Array(this.buf.length + chunk.length);
    merged.set(this.buf);
    merged.set(chunk, this.buf.length);
    let data = merged;
    const frames: Frame[] = [];
    while (data.length > 0) {
      if (data[0] !== FRAME_START) {
        const next = data.indexOf(FRAME_START);
        const skip = next < 0 ? data.length : next;
        this.droppedBytes += skip;
        data = data.subarray(skip);
        continue;
      }
      if (data.length < 3) break;
      const len = (data[1] << 8) | data[2];
      if (len < MIN_FRAME) {
        this.droppedBytes++;
        data = data.subarray(1);
        continue;
      }
      if (data.length < len) break;
      const raw = data.subarray(0, len);
      const crc = (raw[len - 3] << 8) | raw[len - 2];
      if (raw[len - 1] !== FRAME_END || crc !== crc16Modbus(raw, 1, len - 3)) {
        this.droppedBytes++;
        data = data.subarray(1);
        continue;
      }
      frames.push(parseFrame(raw.slice()));
      data = data.subarray(len);
    }
    this.buf = data.slice();
    return frames;
  }

  reset() {
    this.buf = new Uint8Array(0);
  }
}

export type DecodedPayload =
  | { format: 'empty'; value: null }
  | { format: 'ubjson'; value: UbjValue }
  | { format: 'json'; value: unknown }
  | { format: 'text'; value: string }
  | { format: 'binary'; value: string };

/** Best-effort decode of a request argument or response body. */
export function decodePayload(bytes: Uint8Array): DecodedPayload {
  if (bytes.length === 0) return { format: 'empty', value: null };
  if (bytes[0] === 0x7b || bytes[0] === 0x5b) {
    try {
      return { format: 'ubjson', value: decodeUbjson(bytes) };
    } catch {
      // Not UBJSON — probably JSON text, handled below.
    }
  }
  if (isMostlyPrintable(bytes)) {
    const text = bytesToUtf8(bytes);
    if (text !== null) {
      try {
        return { format: 'json', value: JSON.parse(text) };
      } catch {
        return { format: 'text', value: text };
      }
    }
  }
  return { format: 'binary', value: bytesToHex(bytes) };
}

export function payloadToJson(p: DecodedPayload): unknown {
  return p.format === 'ubjson' ? ubjToJson(p.value) : p.value;
}

export const jsonArgs = (value: unknown) => utf8ToBytes(JSON.stringify(value));

// ---- FFI calls (`ffi` method): 0x81 = string arg (u16 LE length), 0xc1 = output buffer of a given size ----

export function ffiArgs(fn: string, args: (string | { out: number })[] = []): Uint8Array {
  const parts: number[] = [];
  const str = (s: Uint8Array) => parts.push(0x81, s.length & 0xff, s.length >> 8, ...s);
  str(utf8ToBytes(fn));
  for (const a of args) {
    if (typeof a === 'string') str(utf8ToBytes(a + '\0'));
    else parts.push(0xc1, a.out & 0xff, a.out >> 8);
  }
  return new Uint8Array(parts);
}

/** FFI result: `04 <int32 LE>` optionally followed by `c1 <u16 len> <buffer>`; the buffer is read up to NUL. */
export function decodeFfiResult(bytes: Uint8Array): { ret: number; out?: string } | null {
  if (bytes.length < 5 || bytes[0] !== 0x04) return null;
  const ret = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength).getInt32(1, true);
  if (bytes.length >= 8 && bytes[5] === 0xc1) {
    const buf = bytes.subarray(8, 8 + (bytes[6] | (bytes[7] << 8)));
    const nul = buf.indexOf(0);
    return { ret, out: bytesToUtf8(buf.subarray(0, nul < 0 ? buf.length : nul)) ?? undefined };
  }
  return { ret };
}

export const int32Le = (n: number) => {
  const out = new Uint8Array(4);
  new DataView(out.buffer).setInt32(0, n, true);
  return out;
};

// ---- App messages (msg_send_ubjson from the watch, msg_recv_ubjson to the watch) ----

export interface AppMessage {
  from: string;
  to: string;
  app: string;
  intent: number | null;
  data: unknown;
  taskId: number | null;
  /** Watch-side timestamp (µs) or phone timestamp (ms) as sent. */
  timestamp: number | null;
  index: number;
  total: number;
  /** Decoded inner message when it is not the usual {intent, data, taskId} JSON. */
  other?: unknown;
  msgBytes: Uint8Array;
}

/**
 * The inner message is JSON text — raw from the phone, wrapped in a UBJSON string from the watch.
 */
export function decodeInnerMessage(msg: Uint8Array): unknown {
  let text: string | null = null;
  if (msg[0] === 0x53) {
    try {
      const v = decodeUbjson(msg);
      if (typeof v === 'string') text = v;
      else return ubjToJson(v);
    } catch {
      // fall through to plain text
    }
  }
  text ??= bytesToUtf8(msg);
  if (text === null) return bytesToHex(msg);
  try {
    return JSON.parse(text);
  } catch {
    return text;
  }
}

/** Splits a decoded inner message into intent fields; anything else lands in `other`. */
export function innerFields(msgBytes: Uint8Array): Pick<AppMessage, 'intent' | 'data' | 'taskId' | 'other'> {
  const inner = decodeInnerMessage(msgBytes);
  if (inner === null || typeof inner !== 'object' || !('intent' in inner)) {
    return { intent: null, data: undefined, taskId: null, other: inner };
  }
  const i = inner as { intent?: unknown; data?: unknown; taskId?: unknown };
  return {
    intent: typeof i.intent === 'number' ? i.intent : null,
    data: i.data,
    taskId: typeof i.taskId === 'number' ? i.taskId : null,
  };
}

export function parseAppMessage(envelope: UbjValue): AppMessage | null {
  if (!envelope || typeof envelope !== 'object' || Array.isArray(envelope) || envelope instanceof Uint8Array) return null;
  const body = envelope.body as { [k: string]: UbjValue } | undefined;
  const content = body?.content as { [k: string]: UbjValue } | undefined;
  if (!content) return null;
  const msgBytes = content.msg instanceof Uint8Array ? content.msg : new Uint8Array(0);
  return {
    from: String(envelope.from ?? ''),
    to: String(envelope.to ?? ''),
    app: String(content.app ?? ''),
    ...innerFields(msgBytes),
    timestamp: typeof content.timestamp === 'number' ? content.timestamp : null,
    index: typeof content.index === 'number' ? content.index : msgBytes.length,
    total: typeof content.total === 'number' ? content.total : msgBytes.length,
    msgBytes,
  };
}

/** Envelope for msg_recv_ubjson, in the exact key order NoiseFit uses. */
export function buildAppMessage(to: string, inner: { intent: number; data: unknown; taskId: number }): Uint8Array {
  const msg = utf8ToBytes(JSON.stringify(inner));
  return encodeUbjson({
    from: 'phone',
    to,
    body: {
      tag: 'message',
      content: { app: to, total: msg.length, msg, index: msg.length, timestamp: Date.now() },
    },
  });
}

/** Intent codes seen in the capture. Labels are inferred from the payloads, not documented. */
export const KNOWN_INTENTS: Record<number, string> = {
  10200: 'Time event (type, timestamp)',
  20300: 'Battery status',
  20700: 'Account binding',
  21101: 'State notification',
  21200: 'State notification',
  21300: 'State notification',
  21301: 'State notification',
  30600: 'Hourly event (Menu app)',
};

export function intentLabel(intent: number | null): string {
  if (intent === null) return 'no intent';
  return KNOWN_INTENTS[intent] ?? 'unknown intent';
}
