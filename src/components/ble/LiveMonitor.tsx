import { activateKeepAwakeAsync, deactivateKeepAwake } from 'expo-keep-awake';
import { router } from 'expo-router';
import { memo, useEffect, useMemo, useState } from 'react';
import { FlatList, Pressable, Text, View } from 'react-native';

import { base64ToBytes } from '@/ble/codec';
import { characteristicName, parseKnownCharacteristic, shortUUID } from '@/ble/gatt';
import { useBleContext } from '@/hooks/BleProvider';
import type { StreamEntry } from '@/hooks/useBle';

import { BinaryView } from './BinaryView';
import { defaultConnectSettings, toConnectionOptions } from './ConnectionSection';
import { PhoneDevicesList } from './PhoneDevicesList';
import { Badge, Button, Row, Toggle, colors, styles } from './ui';

const KEEP_AWAKE_TAG = 'ble-live-monitor';

interface Packet {
  entry: StreamEntry;
  bytes: Uint8Array;
  /** Previous packet on the same characteristic, used for byte diffs and timing. */
  prev: { ts: number; bytes: Uint8Array } | null;
}

interface Channel {
  key: string;
  uuid: string;
  count: number;
  bytes: number;
  firstTs: number;
  lastTs: number;
}

const isIncoming = (e: StreamEntry) => e.source === 'notify' || e.source === 'indicate';

function channelLabel(uuid: string) {
  const name = characteristicName(uuid);
  return name.startsWith('Unknown') ? `vendor ${shortUUID(uuid).slice(0, 8)}` : name;
}

const formatTime = (ts: number) => {
  const d = new Date(ts);
  const pad = (n: number, l = 2) => String(n).padStart(l, '0');
  return `${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}.${pad(d.getMilliseconds(), 3)}`;
};

const hz = (count: number, firstTs: number, lastTs: number) =>
  count > 1 && lastTs > firstTs ? (count / ((lastTs - firstTs) / 1000)).toFixed(1) : '–';

/** Hex dump where bytes that differ from the previous packet on the same channel are highlighted. */
function DiffHex({ bytes, prev }: { bytes: Uint8Array; prev: Uint8Array | null }) {
  if (bytes.length === 0) return <Text style={styles.mono}>(empty)</Text>;
  return (
    <Text style={styles.mono} selectable>
      {Array.from(bytes, (b, i) => {
        const changed = prev != null && (i >= prev.length || prev[i] !== b);
        return (
          <Text key={i} style={changed ? { color: colors.danger, fontWeight: '700' } : undefined}>
            {b.toString(16).padStart(2, '0')}
            {i < bytes.length - 1 ? ' ' : ''}
          </Text>
        );
      })}
    </Text>
  );
}

const PacketRow = memo(function PacketRow({ packet, showBinary }: { packet: Packet; showBinary: boolean }) {
  const { entry, bytes, prev } = packet;
  const parsed = parseKnownCharacteristic(entry.characteristicUUID, bytes);
  return (
    <View style={{ paddingVertical: 6, borderBottomWidth: 0.5, borderColor: colors.border, gap: 3 }}>
      <Row wrap={false}>
        <Text style={styles.muted}>{formatTime(entry.ts)}</Text>
        <Text style={[styles.muted, { width: 64 }]}>{prev ? `+${entry.ts - prev.ts} ms` : 'first'}</Text>
        <Text style={[styles.muted, styles.flex, { color: colors.primary }]} numberOfLines={1}>
          {channelLabel(entry.characteristicUUID)}
        </Text>
        <Text style={styles.muted}>
          {bytes.length} B{entry.source === 'indicate' ? ' · ind' : ''}
        </Text>
      </Row>
      <DiffHex bytes={bytes} prev={prev?.bytes ?? null} />
      {parsed ? <Text style={[styles.mono, { color: colors.success }]}>→ {parsed}</Text> : null}
      {showBinary ? <BinaryView bytes={bytes} /> : null}
    </View>
  );
});

export function LiveMonitor() {
  const ble = useBleContext();
  const [autoSubscribe, setAutoSubscribe] = useState(true);
  const [keepAwake, setKeepAwake] = useState(true);
  const [showBinary, setShowBinary] = useState(false);
  const [paused, setPaused] = useState<StreamEntry[] | null>(null);
  const [channelFilter, setChannelFilter] = useState<string | null>(null);

  const { gatt, connectionStatus, monitorAll } = ble;

  // Subscribe to every notifiable/indicatable characteristic as soon as services are known.
  useEffect(() => {
    if (autoSubscribe && connectionStatus === 'connected' && gatt.length > 0) monitorAll();
  }, [autoSubscribe, connectionStatus, gatt, monitorAll]);

  useEffect(() => {
    if (!keepAwake) return;
    activateKeepAwakeAsync(KEEP_AWAKE_TAG).catch(() => {});
    return () => void deactivateKeepAwake(KEEP_AWAKE_TAG);
  }, [keepAwake]);

  const source = paused ?? ble.stream;

  // Incoming packets only, newest first, each linked to the previous packet on its channel.
  const { packets, channels } = useMemo(() => {
    const incoming = source.filter(isIncoming);
    const last = new Map<string, { ts: number; bytes: Uint8Array }>();
    const byChannel = new Map<string, Channel>();
    const out: Packet[] = new Array(incoming.length);
    for (let i = incoming.length - 1; i >= 0; i--) {
      const entry = incoming[i];
      const bytes = entry.base64 ? base64ToBytes(entry.base64) : new Uint8Array();
      out[i] = { entry, bytes, prev: last.get(entry.key) ?? null };
      last.set(entry.key, { ts: entry.ts, bytes });
      const ch = byChannel.get(entry.key);
      if (ch) {
        ch.count++;
        ch.bytes += bytes.length;
        ch.lastTs = entry.ts;
      } else {
        byChannel.set(entry.key, {
          key: entry.key,
          uuid: entry.characteristicUUID,
          count: 1,
          bytes: bytes.length,
          firstTs: entry.ts,
          lastTs: entry.ts,
        });
      }
    }
    return { packets: out, channels: [...byChannel.values()].sort((a, b) => b.count - a.count) };
  }, [source]);

  const visible = channelFilter ? packets.filter((p) => p.entry.key === channelFilter) : packets;
  const subscriptions = Object.keys(ble.monitoring).length;
  const device = ble.connectedDevice;

  const header = (
    <View style={{ gap: 10, paddingBottom: 8 }}>
      <View style={[styles.card, { borderColor: colors.warn }]}>
        <Text style={[styles.text, { fontWeight: '600' }]}>Noise Pro 6 Max? Use the watch data link instead</Text>
        <Text style={styles.muted}>
          This monitor only sees BLE. That watch sends its data over Classic Bluetooth serial, so BLE subscriptions
          here stay silent.
        </Text>
        <Button title="Open watch data link →" small onPress={() => router.push('/watch')} />
      </View>
      <View style={styles.card}>
        <Row wrap={false}>
          <View style={styles.flex}>
            <Text style={[styles.text, { fontWeight: '700' }]} numberOfLines={1}>
              {device?.name ?? device?.localName ?? device?.id ?? 'No device connected'}
            </Text>
            <Text style={styles.muted}>
              {subscriptions} live subscription{subscriptions === 1 ? '' : 's'} · {packets.length} packets received
            </Text>
          </View>
          <Badge
            label={paused ? 'paused' : connectionStatus}
            color={paused ? colors.warn : connectionStatus === 'connected' ? colors.success : colors.muted}
          />
        </Row>
        {connectionStatus === 'disconnected' ? (
          <>
            <Text style={styles.muted}>
              Pick your watch below (look for the GATT badge) — this monitor then subscribes to everything it can
              stream. Not listed? Scan or enter its MAC address on the main screen.
            </Text>
            <PhoneDevicesList
              ble={ble}
              onConnect={(id) => void ble.connect(id, toConnectionOptions(defaultConnectSettings), true)}
            />
            <Button title="← Main screen" variant="secondary" small onPress={() => router.back()} />
          </>
        ) : null}
        {connectionStatus === 'connected' && gatt.length > 0 && subscriptions === 0 && autoSubscribe ? (
          <Text style={styles.muted}>This device has no characteristics that can notify or indicate.</Text>
        ) : null}
        {ble.connectError ? (
          <Text style={[styles.muted, { color: colors.danger }]}>Last error: {ble.connectError}</Text>
        ) : null}
      </View>

      <Row>
        <Button
          title={paused ? 'Resume' : 'Pause'}
          small
          variant={paused ? 'primary' : 'secondary'}
          onPress={() => setPaused(paused ? null : ble.stream)}
        />
        <Button title="Clear" small variant="secondary" onPress={ble.clearStream} />
        <Button title="Export" small variant="secondary" onPress={() => void ble.exportSession()} />
        {subscriptions ? (
          <Button title="Unsubscribe all" small variant="danger" onPress={ble.stopAllMonitors} />
        ) : (
          <Button title="Subscribe all" small disabled={!gatt.length} onPress={monitorAll} />
        )}
      </Row>
      <Toggle label="Auto-subscribe to every streaming characteristic" value={autoSubscribe} onChange={setAutoSubscribe} />
      <Toggle label="Keep screen awake" value={keepAwake} onChange={setKeepAwake} />
      <Toggle label="Show binary" value={showBinary} onChange={setShowBinary} />

      {channels.length ? (
        <View style={{ gap: 6 }}>
          <Text style={styles.label}>Channels (tap to filter) · red bytes changed since the previous packet</Text>
          <Pressable
            onPress={() => setChannelFilter(null)}
            style={[styles.segment, channelFilter === null && styles.segmentActive]}>
            <Text style={[styles.segmentText, channelFilter === null && styles.segmentTextActive]}>
              All channels · {packets.length}
            </Text>
          </Pressable>
          {channels.map((ch) => {
            const active = channelFilter === ch.key;
            return (
              <Pressable
                key={ch.key}
                onPress={() => setChannelFilter(active ? null : ch.key)}
                style={[styles.segment, active && styles.segmentActive]}>
                <Text style={[styles.segmentText, active && styles.segmentTextActive]} numberOfLines={1}>
                  {channelLabel(ch.uuid)} · {ch.count} pkts · {hz(ch.count, ch.firstTs, ch.lastTs)} Hz · {ch.bytes} B
                </Text>
              </Pressable>
            );
          })}
        </View>
      ) : null}
    </View>
  );

  return (
    <FlatList
      data={visible}
      keyExtractor={(p) => String(p.entry.id)}
      renderItem={({ item }) => <PacketRow packet={item} showBinary={showBinary} />}
      ListHeaderComponent={header}
      ListEmptyComponent={
        connectionStatus === 'connected' ? (
          <Text style={styles.muted}>
            Waiting for data… Use the watch (measure heart rate, open a workout, sync) to make it send packets.
          </Text>
        ) : null
      }
      contentContainerStyle={{ padding: 16, paddingBottom: 48 }}
      style={{ backgroundColor: colors.bg }}
      initialNumToRender={20}
      windowSize={7}
    />
  );
}
