import { Text, View } from 'react-native';

import { base64ToBytes } from '@/ble/codec';

import { colors, styles } from './ui';

const BYTES_PER_ROW = 4;

const toHex = (b: number) => b.toString(16).padStart(2, '0');
const toBin = (b: number) => b.toString(2).padStart(8, '0');
const toAscii = (b: number) => (b >= 0x20 && b < 0x7f ? String.fromCharCode(b) : '.');

/**
 * Byte-by-byte dump: offset | hex | binary (MSB first) | ASCII.
 * Pass either raw `bytes` or a `base64` string as delivered by ble-plx.
 */
export function BinaryView({
  bytes,
  base64,
  startOffset = 0,
}: {
  bytes?: Uint8Array;
  base64?: string | null;
  /** Offset of the first byte within the enclosing packet, for the offset column. */
  startOffset?: number;
}) {
  const data = bytes ?? (base64 ? base64ToBytes(base64) : new Uint8Array());
  if (data.length === 0) return <Text style={styles.muted}>(no bytes)</Text>;

  const rows: Uint8Array[] = [];
  for (let i = 0; i < data.length; i += BYTES_PER_ROW) rows.push(data.subarray(i, i + BYTES_PER_ROW));

  return (
    <View style={[styles.codeBlock, { gap: 0 }]}>
      <Text style={[styles.mono, { color: colors.muted, fontSize: 10 }]}>
        off  hex          binary                              ascii
      </Text>
      {rows.map((row, r) => {
        const hex = Array.from(row, toHex).join(' ').padEnd(BYTES_PER_ROW * 3 - 1);
        const bin = Array.from(row, toBin).join(' ').padEnd(BYTES_PER_ROW * 9 - 1);
        return (
          <Text key={r} style={[styles.mono, { fontSize: 10 }]} selectable>
            <Text style={{ color: colors.muted }}>{String(startOffset + r * BYTES_PER_ROW).padStart(3, '0')}  </Text>
            <Text style={{ color: colors.primary }}>{hex}  </Text>
            {bin}
            <Text style={{ color: colors.success }}>  {Array.from(row, toAscii).join('')}</Text>
          </Text>
        );
      })}
    </View>
  );
}
