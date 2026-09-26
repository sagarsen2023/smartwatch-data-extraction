import { base64ToBytes, bytesToHex, bytesToUtf8, readUint16LE } from './codec';

/**
 * Parser for raw BLE advertisement packets (Device.rawScanRecord).
 * A packet is a sequence of AD structures: [length][type][data…], where length covers type + data.
 */

export interface AdStructure {
  offset: number;
  length: number;
  type: number;
  typeName: string;
  /** Every byte of the structure, including the length and type bytes. */
  raw: Uint8Array;
  data: Uint8Array;
  /** Human-readable interpretation, one line per fact. */
  decoded: string[];
}

const AD_TYPES: Record<number, string> = {
  0x01: 'Flags',
  0x02: 'Incomplete 16-bit Service UUIDs',
  0x03: 'Complete 16-bit Service UUIDs',
  0x04: 'Incomplete 32-bit Service UUIDs',
  0x05: 'Complete 32-bit Service UUIDs',
  0x06: 'Incomplete 128-bit Service UUIDs',
  0x07: 'Complete 128-bit Service UUIDs',
  0x08: 'Shortened Local Name',
  0x09: 'Complete Local Name',
  0x0a: 'TX Power Level',
  0x0d: 'Class of Device',
  0x12: 'Peripheral Connection Interval Range',
  0x14: '16-bit Service Solicitation UUIDs',
  0x15: '128-bit Service Solicitation UUIDs',
  0x16: 'Service Data (16-bit UUID)',
  0x19: 'Appearance',
  0x1b: 'LE Bluetooth Device Address',
  0x20: 'Service Data (32-bit UUID)',
  0x21: 'Service Data (128-bit UUID)',
  0xff: 'Manufacturer Specific Data',
};

/** Bluetooth SIG company identifiers commonly seen around phones and wearables. */
export const COMPANY_NAMES: Record<number, string> = {
  0x0006: 'Microsoft',
  0x000f: 'Broadcom',
  0x0059: 'Nordic Semiconductor',
  0x004c: 'Apple',
  0x0075: 'Samsung',
  0x0087: 'Garmin',
  0x00e0: 'Google',
  0x0157: 'Huami (Amazfit / Mi Band)',
  0x027d: 'Huawei',
  0x02e5: 'Espressif',
  0x038f: 'Xiaomi',
  0x0499: 'Ruuvi',
  0x05a7: 'Sonos',
  0x0822: 'Fitbit',
};

const SERVICE_DATA_NAMES: Record<string, string> = {
  fe2c: 'Google Fast Pair',
  fe9f: 'Google',
  fd6f: 'Exposure Notification',
  feaa: 'Eddystone beacon',
  fe95: 'Xiaomi MiBeacon',
  fee0: 'Huami / Mi Band',
  fd5a: 'Samsung',
  fe07: 'Sonos',
  fef3: 'Google',
  fcf1: 'Google Nearby presence',
};

/** Apple Nearby Info action codes — undocumented, from community reverse-engineering. */
const NEARBY_ACTIONS: Record<number, string> = {
  0x1: 'idle or locked',
  0x3: 'idle',
  0x5: 'audio playing, screen locked',
  0x7: 'screen on',
  0x9: 'video playing',
  0xa: 'watch on wrist, unlocked',
  0xb: 'recent user interaction',
  0xd: 'user driving',
  0xe: 'phone or FaceTime call',
};

const MICROSOFT_DEVICE_TYPES: Record<number, string> = {
  1: 'Xbox One',
  6: 'Apple iPhone',
  7: 'Apple iPad',
  8: 'Android device',
  9: 'Windows desktop',
  11: 'Windows Phone',
  12: 'Linux device',
  13: 'Windows IoT',
  14: 'Surface Hub',
  15: 'Windows laptop',
};

const APPLE_TYPES: Record<number, string> = {
  0x02: 'iBeacon',
  0x05: 'AirDrop',
  0x07: 'Proximity Pairing (AirPods / Beats)',
  0x08: 'Hey Siri',
  0x09: 'AirPlay Target',
  0x0a: 'AirPlay Source',
  0x0b: 'Magic Switch (Apple Watch)',
  0x0c: 'Handoff',
  0x0d: 'Wi-Fi Tethering Target',
  0x0e: 'Wi-Fi Tethering Source',
  0x0f: 'Nearby Action',
  0x10: 'Nearby Info (iPhone / iPad / Mac / Watch)',
  0x12: 'Find My (offline finding)',
  0x16: 'Nearby Action (short)',
};

const hex16 = (n: number) => `0x${n.toString(16).padStart(4, '0')}`;

export const companyName = (id: number) => COMPANY_NAMES[id] ?? `unknown company ${hex16(id)}`;

/** UUIDs inside advertisements are little-endian, so bytes are reversed for display. */
function uuidList(data: Uint8Array, size: 2 | 4 | 16): string[] {
  const out: string[] = [];
  for (let i = 0; i + size <= data.length; i += size) out.push(bytesToHex(data.slice(i, i + size).reverse(), ''));
  return out;
}

function decodeFlags(flags: number): string[] {
  const bits = [
    'LE Limited Discoverable',
    'LE General Discoverable',
    'BR/EDR (Classic) not supported',
    'LE + BR/EDR controller',
    'LE + BR/EDR host',
  ];
  return bits.filter((_, i) => flags & (1 << i)).map((b) => `✓ ${b}`);
}

/** Apple packs several [type][length][payload] records into one manufacturer data block. */
function decodeApple(payload: Uint8Array): string[] {
  const out: string[] = [];
  let i = 0;
  while (i + 1 < payload.length) {
    const type = payload[i];
    const len = payload[i + 1];
    const body = payload.slice(i + 2, i + 2 + len);
    out.push(`Apple ${APPLE_TYPES[type] ?? `type 0x${type.toString(16)}`} (${len} B): ${bytesToHex(body)}`);
    if (type === 0x09 && body.length >= 6) {
      out.push(`  flags 0x${body[0].toString(16)} · seed 0x${body[1].toString(16)} · IPv4 ${body[2]}.${body[3]}.${body[4]}.${body[5]}`);
    }
    if (type === 0x10 && body.length >= 2) {
      const action = body[0] & 0x0f;
      out.push(
        `  status 0x${(body[0] >> 4).toString(16)} · action 0x${action.toString(16)} (${NEARBY_ACTIONS[action] ?? 'unknown'}) · data flags 0x${body[1].toString(16)}`,
      );
    }
    if (type === 0x0c && body.length >= 3) {
      out.push(`  clipboard 0x${body[0].toString(16)} · sequence ${bytesToHex(body.slice(1, 3))} · rest AES-encrypted`);
    }
    if (type === 0x12) {
      out.push(len <= 2 ? '  short form: device is near its owner' : '  full form: separated from owner (public key in payload + MAC)');
    }
    if (type === 0x02 && body.length >= 21) {
      const uuid = bytesToHex(body.slice(0, 16), '');
      out.push(`  iBeacon uuid ${uuid} major ${(body[16] << 8) | body[17]} minor ${(body[18] << 8) | body[19]}`);
    }
    i += 2 + len;
  }
  return out;
}

function decodeManufacturer(data: Uint8Array): string[] {
  if (data.length < 2) return ['(too short)'];
  const company = readUint16LE(data, 0);
  const payload = data.slice(2);
  const lines = [`Company: ${companyName(company)} (${hex16(company)})`, `Payload (${payload.length} B): ${bytesToHex(payload)}`];
  if (company === 0x004c) lines.push(...decodeApple(payload));
  if (company === 0x0006 && payload[0] === 0x03) lines.push('Microsoft Swift Pair beacon');
  if (company === 0x0006 && payload[0] === 0x01 && payload.length >= 2) {
    const deviceType = payload[1] & 0x1f;
    lines.push(`Microsoft CDP beacon · device type ${deviceType} (${MICROSOFT_DEVICE_TYPES[deviceType] ?? 'unknown'})`);
  }
  return lines;
}

const formatBattery = (b: number) => `${(b & 0x7f) === 0x7f ? 'unknown' : `${b & 0x7f}%`}${b & 0x80 ? ' charging' : ''}`;

/**
 * Google Fast Pair (0xFE2C). 3 bytes = discoverable (model id). Otherwise: flags byte, then fields with a
 * header byte of (length << 4 | type): 0/2 account key filter, 1 salt, 3/4 battery (left, right, case).
 */
function decodeFastPair(payload: Uint8Array): string[] {
  if (payload.length === 3) return [`Discoverable · model id 0x${bytesToHex(payload, '')}`];
  const out = ['Already paired (not discoverable)'];
  let i = 1;
  while (i < payload.length) {
    const len = payload[i] >> 4;
    const type = payload[i] & 0x0f;
    const field = payload.slice(i + 1, i + 1 + len);
    if (type === 0 || type === 2) out.push(`Account key filter: ${bytesToHex(field)}`);
    else if (type === 1) out.push(`Salt: ${bytesToHex(field)}`);
    else if (type === 3 || type === 4) {
      const [left, right, box] = Array.from(field, formatBattery);
      out.push(`Battery L ${left ?? '—'} / R ${right ?? '—'} / case ${box ?? '—'}${type === 4 ? ' (hidden in UI)' : ''}`);
    } else out.push(`Field type ${type}: ${bytesToHex(field)}`);
    i += 1 + len;
  }
  return out;
}

function decodeServiceData(data: Uint8Array, uuidSize: 2 | 4 | 16): string[] {
  if (data.length < uuidSize) return ['(too short)'];
  const uuid = bytesToHex(data.slice(0, uuidSize).reverse(), '');
  const payload = data.slice(uuidSize);
  const lines = [
    `Service ${uuid}${SERVICE_DATA_NAMES[uuid] ? ` — ${SERVICE_DATA_NAMES[uuid]}` : ''}`,
    `Payload (${payload.length} B): ${bytesToHex(payload)}`,
  ];
  if (uuid === 'fe2c') lines.push(...decodeFastPair(payload));
  return lines;
}

function decodeStructure(type: number, data: Uint8Array): string[] {
  switch (type) {
    case 0x01:
      return decodeFlags(data[0] ?? 0);
    case 0x02:
    case 0x03:
    case 0x14:
      return uuidList(data, 2);
    case 0x04:
    case 0x05:
      return uuidList(data, 4);
    case 0x06:
    case 0x07:
    case 0x15:
      return uuidList(data, 16);
    case 0x08:
    case 0x09:
      return [`"${bytesToUtf8(data) ?? bytesToHex(data)}"`];
    case 0x0a:
      return [`${(data[0] << 24) >> 24} dBm`];
    case 0x19:
      return [`Appearance ${hex16(readUint16LE(data, 0))}`];
    case 0x16:
      return decodeServiceData(data, 2);
    case 0x20:
      return decodeServiceData(data, 4);
    case 0x21:
      return decodeServiceData(data, 16);
    case 0xff:
      return decodeManufacturer(data);
    default:
      return [];
  }
}

export function parseAdvertisement(base64: string | null): AdStructure[] {
  if (!base64) return [];
  const bytes = base64ToBytes(base64);
  const structures: AdStructure[] = [];
  let offset = 0;
  while (offset < bytes.length) {
    const length = bytes[offset];
    if (length === 0) break; // zero padding at the end of the packet
    const raw = bytes.slice(offset, offset + 1 + length);
    const type = raw[1];
    const data = raw.slice(2);
    structures.push({
      offset,
      length,
      type,
      typeName: AD_TYPES[type] ?? `Unknown type 0x${type.toString(16)}`,
      raw,
      data,
      decoded: decodeStructure(type, data),
    });
    offset += 1 + length;
  }
  return structures;
}

/** One-line guess at what kind of device is advertising, to help pick the watch out of the crowd. */
export function classifyAdvertisement(structures: AdStructure[]): string | null {
  for (const s of structures) {
    if (s.type === 0xff && s.data.length >= 2) {
      const company = readUint16LE(s.data, 0);
      if (company === 0x004c) {
        const appleType = APPLE_TYPES[s.data[2]];
        return `Apple${appleType ? ` · ${appleType}` : ''}`;
      }
      if (company === 0x0006 && s.data[2] === 0x01) {
        return `Microsoft · ${MICROSOFT_DEVICE_TYPES[s.data[3] & 0x1f] ?? 'CDP beacon'}`;
      }
      return companyName(company);
    }
    if ((s.type === 0x16 || s.type === 0x20 || s.type === 0x21) && s.data.length >= 2) {
      const uuid = bytesToHex(s.data.slice(0, 2).reverse(), '');
      if (SERVICE_DATA_NAMES[uuid]) return SERVICE_DATA_NAMES[uuid];
    }
    if (s.type === 0x08 || s.type === 0x09) return `Named: ${bytesToUtf8(s.data) ?? '?'}`;
  }
  return null;
}
