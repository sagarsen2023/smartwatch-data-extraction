import {
  base64ToBytes,
  bytesToAscii,
  bytesToHex,
  bytesToUtf8,
  isMostlyPrintable,
  numericViews,
  readSFloat32,
  readUint16LE,
} from './codec';

const BLUETOOTH_BASE_SUFFIX = '-0000-1000-8000-00805f9b34fb';

/** "0000180d-0000-1000-8000-00805f9b34fb" -> "180d". Vendor (128-bit) UUIDs are returned lowercased as-is. */
export function shortUUID(uuid: string): string {
  const lower = uuid.toLowerCase();
  if (lower.length === 36 && lower.endsWith(BLUETOOTH_BASE_SUFFIX) && lower.startsWith('0000')) {
    return lower.slice(4, 8);
  }
  return lower;
}

const SERVICE_NAMES: Record<string, string> = {
  '1800': 'Generic Access',
  '1801': 'Generic Attribute',
  '1805': 'Current Time',
  '180a': 'Device Information',
  '180d': 'Heart Rate',
  '180f': 'Battery',
  '1809': 'Health Thermometer',
  '1810': 'Blood Pressure',
  '1814': 'Running Speed & Cadence',
  '1816': 'Cycling Speed & Cadence',
  '181c': 'User Data',
  '181d': 'Weight Scale',
  '1822': 'Pulse Oximeter',
  '183e': 'Physical Activity Monitor',
  fe59: 'Nordic DFU',
  fee0: 'Huami / Mi Band (vendor)',
  fee1: 'Huami / Mi Band auth (vendor)',
  fe95: 'Xiaomi (vendor)',
  '6e400001-b5a3-f393-e0a9-e50e24dcca9e': 'Nordic UART Service',
};

const CHARACTERISTIC_NAMES: Record<string, string> = {
  '2a00': 'Device Name',
  '2a01': 'Appearance',
  '2a04': 'Peripheral Preferred Connection Params',
  '2a05': 'Service Changed',
  '2a19': 'Battery Level',
  '2a1c': 'Temperature Measurement',
  '2a23': 'System ID',
  '2a24': 'Model Number',
  '2a25': 'Serial Number',
  '2a26': 'Firmware Revision',
  '2a27': 'Hardware Revision',
  '2a28': 'Software Revision',
  '2a29': 'Manufacturer Name',
  '2a2b': 'Current Time',
  '2a35': 'Blood Pressure Measurement',
  '2a37': 'Heart Rate Measurement',
  '2a38': 'Body Sensor Location',
  '2a39': 'Heart Rate Control Point',
  '2a50': 'PnP ID',
  '2a53': 'RSC Measurement',
  '2a5f': 'PLX Continuous Measurement',
  '2aa6': 'Central Address Resolution',
  '6e400002-b5a3-f393-e0a9-e50e24dcca9e': 'UART RX (write to device)',
  '6e400003-b5a3-f393-e0a9-e50e24dcca9e': 'UART TX (notifications from device)',
};

const DESCRIPTOR_NAMES: Record<string, string> = {
  '2900': 'Extended Properties',
  '2901': 'User Description',
  '2902': 'Client Characteristic Configuration (CCCD)',
  '2903': 'Server Characteristic Configuration',
  '2904': 'Presentation Format',
};

export const serviceName = (uuid: string) => SERVICE_NAMES[shortUUID(uuid)] ?? 'Unknown / vendor service';
export const characteristicName = (uuid: string) =>
  CHARACTERISTIC_NAMES[shortUUID(uuid)] ?? 'Unknown / vendor characteristic';
export const descriptorName = (uuid: string) => DESCRIPTOR_NAMES[shortUUID(uuid)] ?? 'Unknown descriptor';

const BODY_SENSOR_LOCATIONS = ['Other', 'Chest', 'Wrist', 'Finger', 'Hand', 'Ear Lobe', 'Foot'];
const STRING_CHARACTERISTICS = new Set(['2a00', '2a24', '2a25', '2a26', '2a27', '2a28', '2a29']);

function parseHeartRate(b: Uint8Array): string {
  const flags = b[0];
  const is16Bit = (flags & 0x01) !== 0;
  let offset = 1;
  const bpm = is16Bit ? readUint16LE(b, offset) : b[offset];
  offset += is16Bit ? 2 : 1;
  const parts = [`${bpm} bpm`];
  const contact = (flags >> 1) & 0x03;
  if (contact === 2) parts.push('no skin contact');
  if (contact === 3) parts.push('skin contact');
  if (flags & 0x08) {
    parts.push(`energy ${readUint16LE(b, offset)} kJ`);
    offset += 2;
  }
  if (flags & 0x10) {
    const rr: number[] = [];
    for (; offset + 1 < b.length; offset += 2) rr.push(Math.round((readUint16LE(b, offset) / 1024) * 1000));
    if (rr.length) parts.push(`RR ${rr.join('/')} ms`);
  }
  return parts.join(' · ');
}

function parseTemperature(b: Uint8Array): string {
  const unit = b[0] & 0x01 ? '°F' : '°C';
  return `${readSFloat32(b, 1).toFixed(2)} ${unit}`;
}

function parseCurrentTime(b: Uint8Array): string {
  const pad = (n: number) => String(n).padStart(2, '0');
  return `${readUint16LE(b, 0)}-${pad(b[2])}-${pad(b[3])} ${pad(b[4])}:${pad(b[5])}:${pad(b[6])}`;
}

function parseRsc(b: Uint8Array): string {
  const speed = readUint16LE(b, 1) / 256;
  return `${speed.toFixed(2)} m/s · cadence ${b[3]} spm`;
}

/** Decodes standard SIG characteristics. Returns null for unknown/vendor characteristics. */
export function parseKnownCharacteristic(uuid: string, bytes: Uint8Array): string | null {
  const id = shortUUID(uuid);
  if (bytes.length === 0) return null;
  try {
    if (STRING_CHARACTERISTICS.has(id)) return bytesToUtf8(bytes);
    switch (id) {
      case '2a19':
        return `${bytes[0]}%`;
      case '2a37':
        return parseHeartRate(bytes);
      case '2a38':
        return BODY_SENSOR_LOCATIONS[bytes[0]] ?? `code ${bytes[0]}`;
      case '2a1c':
        return parseTemperature(bytes);
      case '2a2b':
        return parseCurrentTime(bytes);
      case '2a53':
        return parseRsc(bytes);
      case '2a01':
        return `appearance 0x${readUint16LE(bytes, 0).toString(16).padStart(4, '0')}`;
      case '2902': {
        const v = readUint16LE(bytes, 0);
        return v === 0 ? 'notifications off' : v === 1 ? 'notifications on' : v === 2 ? 'indications on' : `0x${v.toString(16)}`;
      }
      case '2901':
        return bytesToUtf8(bytes);
    }
  } catch {
    return null;
  }
  return null;
}

export interface DecodedValue {
  length: number;
  hex: string;
  ascii: string;
  utf8: string | null;
  numeric: string[];
  /** Human-readable interpretation for standard SIG characteristics. */
  parsed: string | null;
}

export function decodeValue(uuid: string, base64: string | null): DecodedValue | null {
  if (base64 == null) return null;
  const bytes = base64ToBytes(base64);
  return {
    length: bytes.length,
    hex: bytesToHex(bytes),
    ascii: bytesToAscii(bytes),
    utf8: isMostlyPrintable(bytes) ? bytesToUtf8(bytes) : null,
    numeric: numericViews(bytes),
    parsed: parseKnownCharacteristic(uuid, bytes),
  };
}

/** Manufacturer data starts with a 16-bit little-endian Bluetooth SIG company identifier. */
export function decodeManufacturerData(base64: string | null): { companyId: string; payloadHex: string } | null {
  if (!base64) return null;
  const bytes = base64ToBytes(base64);
  if (bytes.length < 2) return null;
  return {
    companyId: `0x${readUint16LE(bytes, 0).toString(16).padStart(4, '0')}`,
    payloadHex: bytesToHex(bytes.subarray(2)),
  };
}
