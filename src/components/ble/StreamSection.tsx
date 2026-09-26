import { memo, useMemo, useState } from 'react';
import { Text, View } from 'react-native';

import { base64ToBytes, bytesToHex } from '@/ble/codec';
import { characteristicName, parseKnownCharacteristic, shortUUID } from '@/ble/gatt';
import type { StreamEntry, UseBle } from '@/hooks/useBle';

import { BinaryView } from './BinaryView';
import { Badge, Button, Row, Section, Segmented, Toggle, colors, styles } from './ui';

const MAX_VISIBLE = 100;

const formatTime = (ts: number) => {
  const d = new Date(ts);
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

const SOURCE_COLORS: Record<StreamEntry['source'], string> = {
  notify: colors.success,
  indicate: colors.success,
  read: colors.primary,
  write: colors.warn,
  'write-no-response': colors.warn,
  'descriptor-read': colors.muted,
  'descriptor-write': colors.muted,
};

const StreamRow = memo(function StreamRow({ entry, showBinary }: { entry: StreamEntry; showBinary: boolean }) {
  const uuid = entry.descriptorUUID ?? entry.characteristicUUID;
  const bytes = entry.base64 ? base64ToBytes(entry.base64) : new Uint8Array();
  const parsed = parseKnownCharacteristic(uuid, bytes);
  return (
    <View style={{ borderBottomWidth: 0.5, borderColor: colors.border, paddingVertical: 4, gap: 2 }}>
      <Row wrap={false}>
        <Text style={styles.muted}>{formatTime(entry.ts)}</Text>
        <Text style={[styles.muted, { color: SOURCE_COLORS[entry.source] }]}>{entry.source}</Text>
        <Text style={[styles.muted, styles.flex]} numberOfLines={1}>
          {characteristicName(uuid)} ({shortUUID(uuid).slice(0, 8)})
        </Text>
      </Row>
      <Text style={styles.mono} selectable>
        {bytes.length ? bytesToHex(bytes) : '(empty)'}
        {parsed ? `  → ${parsed}` : ''}
      </Text>
      {showBinary ? <BinaryView bytes={bytes} /> : null}
    </View>
  );
});

export function StreamSection({ ble }: { ble: UseBle }) {
  const [filter, setFilter] = useState('all');
  const [onlyChanges, setOnlyChanges] = useState(false);
  const [showBinary, setShowBinary] = useState(false);
  const [paused, setPaused] = useState<StreamEntry[] | null>(null);

  const source = paused ?? ble.stream;

  const filterOptions = useMemo(
    () => [
      { label: 'All', value: 'all' },
      ...Object.keys(ble.stats).map((key) => {
        const [, , chr, desc] = key.split('|');
        return { label: `${desc ? 'desc ' : ''}${characteristicName(desc ?? chr)}`, value: key };
      }),
    ],
    [ble.stats],
  );

  const visible = useMemo(() => {
    let entries = filter === 'all' ? source : source.filter((e) => e.key === filter);
    if (onlyChanges) {
      // Stream is newest-first: keep an entry only if it differs from the next-older one for the same key.
      const olderValue = new Map<string, string | null>();
      const kept: StreamEntry[] = [];
      for (let i = entries.length - 1; i >= 0; i--) {
        const e = entries[i];
        if (!olderValue.has(e.key) || olderValue.get(e.key) !== e.base64) kept.push(e);
        olderValue.set(e.key, e.base64);
      }
      entries = kept.reverse();
    }
    return entries.slice(0, MAX_VISIBLE);
  }, [filter, onlyChanges, source]);

  const statRows = Object.entries(ble.stats).sort((a, b) => b[1].count - a[1].count);

  return (
    <Section
      step={8}
      title="Live data stream"
      subtitle="Everything read, written or notified — recorded for analysis"
      right={<Badge label={`${ble.stream.length}`} color={ble.stream.length ? colors.primary : colors.muted} />}>
      <Row>
        <Button
          title={paused ? 'Resume view' : 'Pause view'}
          small
          variant="secondary"
          onPress={() => setPaused(paused ? null : ble.stream)}
        />
        <Button title="Clear" small variant="secondary" onPress={ble.clearStream} />
        <Button title="Export JSON" small onPress={() => void ble.exportSession()} />
      </Row>

      {statRows.length ? (
        <View style={styles.codeBlock}>
          <Text style={styles.label}>Per-characteristic traffic</Text>
          {statRows.map(([key, s]) => {
            const [, , chr, desc] = key.split('|');
            const seconds = (s.lastTs - s.firstTs) / 1000;
            return (
              <Text key={key} style={styles.mono} numberOfLines={1}>
                {String(s.count).padStart(5)} pkts {String(s.bytes).padStart(6)} B{' '}
                {seconds > 0 ? `${(s.count / seconds).toFixed(1).padStart(5)} Hz` : '      -'}{' '}
                {characteristicName(desc ?? chr)}
              </Text>
            );
          })}
        </View>
      ) : null}

      {filterOptions.length > 1 ? <Segmented options={filterOptions} value={filter} onChange={setFilter} /> : null}
      <Toggle label="Only show changed values" value={onlyChanges} onChange={setOnlyChanges} />
      <Toggle label="Show binary for every packet" value={showBinary} onChange={setShowBinary} />

      {visible.length === 0 ? (
        <Text style={styles.muted}>No data yet. Read a characteristic or start monitoring in step 7.</Text>
      ) : (
        <View>
          {visible.map((entry) => (
            <StreamRow key={entry.id} entry={entry} showBinary={showBinary} />
          ))}
        </View>
      )}
      {source.length > MAX_VISIBLE ? (
        <Text style={styles.muted}>Showing latest {MAX_VISIBLE}. Export to get all {source.length} entries.</Text>
      ) : null}
    </Section>
  );
}
