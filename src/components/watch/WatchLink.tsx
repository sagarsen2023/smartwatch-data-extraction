import { useEffect, useMemo, useState } from 'react';
import { Platform, Pressable, ScrollView, StyleSheet, Text, View } from 'react-native';

import { hexToBytes, utf8ToBytes } from '@/ble/codec';
import { Badge, Button, Field, KeyValue, Row, Section, Toggle, colors, styles } from '@/components/ble/ui';
import { useBleContext } from '@/hooks/BleProvider';
import type { FeedEntry, LinkStatus } from '@/hooks/useWatchLink';
import { useWatchLinkContext } from '@/hooks/WatchLinkProvider';

const STATUS_COLOR: Record<LinkStatus, string> = {
  idle: colors.muted,
  connecting: colors.warn,
  handshaking: colors.warn,
  connected: colors.success,
  disconnected: colors.danger,
};

const MAC_RE = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/;

const time = (ms: number) => {
  const d = new Date(ms);
  return `${d.toTimeString().slice(0, 8)}.${String(d.getMilliseconds()).padStart(3, '0')}`;
};

const json = (v: unknown) => {
  if (v === undefined) return '';
  try {
    return typeof v === 'string' ? v : JSON.stringify(v);
  } catch {
    return String(v);
  }
};

export function WatchLink({ initialAddress }: { initialAddress?: string }) {
  const link = useWatchLinkContext();
  const ble = useBleContext();
  const { refreshPhoneDevices } = ble;

  const [mac, setMac] = useState(initialAddress ?? '');
  const [secure, setSecure] = useState(true);
  const [channel, setChannel] = useState('');
  const [showRaw, setShowRaw] = useState(false);
  const [app, setApp] = useState('launcher');
  const [intent, setIntent] = useState('20300');
  const [intentData, setIntentData] = useState('{}');
  const [method, setMethod] = useState('svc_systemstorage_get');
  const [methodArgs, setMethodArgs] = useState('{"keys": ["systemVersion"]}');
  const [argsAsHex, setArgsAsHex] = useState(false);
  const [sendError, setSendError] = useState<string | null>(null);

  useEffect(() => {
    if (Platform.OS === 'android') void refreshPhoneDevices();
  }, [refreshPhoneDevices]);

  // The watch's data channel is Classic Bluetooth, so only paired Classic / dual-mode devices qualify.
  const candidates = useMemo(
    () =>
      ble.phoneDevices
        .filter((d) => d.bonded && d.type !== 'le')
        .sort((a, b) => Number(b.majorClass === 'wearable') - Number(a.majorClass === 'wearable')),
    [ble.phoneDevices],
  );

  const normalizedMac = mac.trim().toUpperCase().replace(/-/g, ':');
  const macValid = MAC_RE.test(normalizedMac);
  const channelNumber = channel.trim() === '' ? null : Number(channel);
  const channelValid = channelNumber === null || (Number.isInteger(channelNumber) && channelNumber >= 1 && channelNumber <= 30);
  const busy = link.status === 'connecting' || link.status === 'handshaking';
  const linked = link.status === 'connected' || link.status === 'handshaking';

  const run = (action: () => Promise<unknown>) => {
    setSendError(null);
    action().catch((e) => setSendError(e instanceof Error ? e.message : String(e)));
  };

  const sendIntent = () => {
    let data: unknown;
    try {
      data = JSON.parse(intentData || '{}');
    } catch {
      setSendError('Intent data must be valid JSON');
      return;
    }
    run(() => link.sendIntent(app.trim(), Number(intent), data));
  };

  const callMethod = () => {
    const args = argsAsHex ? hexToBytes(methodArgs) : utf8ToBytes(methodArgs);
    if (!args) {
      setSendError('Arguments are not valid hex');
      return;
    }
    run(() => link.callMethod(method.trim(), args));
  };

  const intentStats = Object.values(link.intents).sort((a, b) => b.lastAt - a.lastAt);

  if (Platform.OS !== 'android') {
    return (
      <View style={local.screen}>
        <Text style={styles.text}>Classic Bluetooth serial links are only available on Android.</Text>
      </View>
    );
  }

  return (
    <ScrollView style={local.screen} contentContainerStyle={local.content} keyboardShouldPersistTaps="handled">
      <Text style={styles.muted}>
        Noise Pro 6 Max–type watches (RT-Thread) send their app data over a Classic Bluetooth serial channel (SPP),
        not BLE. This screen opens that channel, performs the same handshake NoiseFit does, and decodes everything
        the watch sends.
      </Text>

      <Section step={1} title="Connect to the watch" subtitle="Classic Bluetooth serial (SPP)" right={<Badge label={link.status} color={STATUS_COLOR[link.status]} />}>
        <View style={[styles.codeBlock, { backgroundColor: '#fff7ed' }]}>
          <Text style={[styles.text, { color: colors.warn, fontWeight: '600' }]}>Force-stop NoiseFit first</Text>
          <Text style={styles.muted}>
            The watch accepts one data connection. While NoiseFit holds it, connecting here fails. Settings → Apps →
            NoiseFit → Force stop. Calls and notifications over the other Bluetooth profiles keep working.
          </Text>
        </View>

        <Row wrap={false}>
          <Text style={[styles.subheading, styles.flex]}>Paired Classic devices</Text>
          <Button title="Refresh" small variant="secondary" onPress={() => void refreshPhoneDevices()} />
        </Row>
        {ble.phoneDevicesError ? <Text style={[styles.muted, { color: colors.danger }]}>{ble.phoneDevicesError}</Text> : null}
        <Text style={styles.muted}>
          Watch not listed (e.g. after removing it in NoiseFit)? Type its MAC below and connect — Android shows a
          pairing prompt. Or pair &quot;Pro 6 Max Calling&quot; in Android Bluetooth settings first.
        </Text>
        {candidates.map((d) => {
          const selected = d.address === normalizedMac;
          return (
            <Pressable
              key={d.address}
              onPress={() => setMac(d.address)}
              style={[styles.card, selected && { borderColor: colors.primary, borderWidth: 1.5 }]}>
              <Row wrap={false}>
                <View style={styles.flex}>
                  <Text style={[styles.text, { fontWeight: '600' }]} numberOfLines={1}>
                    {d.alias ?? d.name ?? 'Unnamed device'}
                  </Text>
                  <Text style={styles.muted}>{d.address}</Text>
                </View>
                {d.majorClass === 'wearable' ? <Badge label="wearable" color={colors.primary} /> : null}
                {d.connected ? <Badge label="connected" color={colors.success} /> : null}
              </Row>
            </Pressable>
          );
        })}

        <Field label="Watch MAC address" value={mac} onChangeText={setMac} placeholder="B0:38:E2:XX:XX:XX" autoCapitalize="characters" />
        <Toggle label="Use existing pairing (secure RFCOMM)" value={secure} onChange={setSecure} />
        <Field
          label="RFCOMM channel (blank = find the SPP service automatically)"
          value={channel}
          onChangeText={setChannel}
          placeholder="e.g. 12"
          keyboardType="number-pad"
        />
        <Row>
          <Button
            title={busy ? 'Connecting…' : 'Connect'}
            disabled={!macValid || !channelValid || busy || linked || !link.available}
            onPress={() => void link.connect(normalizedMac, { secure, channel: channelNumber })}
          />
          <Button title="Disconnect" variant="danger" disabled={!linked} onPress={link.disconnect} />
        </Row>
        {!link.available ? (
          <Text style={[styles.text, { color: colors.danger }]}>
            This installed build predates the serial link. Rebuild the development build, then reopen this screen.
          </Text>
        ) : null}
        {link.error ? <Text style={[styles.text, { color: colors.danger }]}>{link.error}</Text> : null}
      </Section>

      <Section step={2} title="Watch" subtitle={link.address ?? 'not connected'}>
        <KeyValue
          k="Battery"
          v={link.info.battery ? `${link.info.battery.level}%${link.info.battery.charging ? ' (charging)' : ''} · ${time(link.info.battery.at)}` : '—'}
        />
        <KeyValue k="Serial" v={link.info.serial ?? '—'} />
        <KeyValue k="Address" v={link.info.address ?? '—'} />
        <KeyValue k="Firmware" v={link.info.firmware ?? '—'} />
        <KeyValue k="Protocol (udbd)" v={link.info.udbdVersion ?? '—'} />
        <KeyValue k="Max frame (mtu)" v={link.info.mtu ?? '—'} />
        <KeyValue k="Colour code" v={link.info.color ?? '—'} />
        <KeyValue
          k="Traffic"
          v={`${link.counters.framesIn} frames in · ${link.counters.framesOut} out · ${link.counters.bytesIn} B in · ${link.counters.droppedBytes} B unparsed`}
        />
        <Row>
          <Button title="Battery" small disabled={!linked} onPress={() => run(link.requestBattery)} />
          <Button title="Device info" small disabled={!linked} onPress={() => run(link.refreshDeviceInfo)} />
          <Button title="Redo handshake" small variant="secondary" disabled={!linked} onPress={() => void link.handshake()} />
        </Row>
      </Section>

      <Section step={3} title="Intents seen" subtitle={`${intentStats.length} distinct · discovery`}>
        <Text style={styles.muted}>
          Every app message the watch sends is keyed by an intent code. Use the watch (open apps, measure heart rate,
          start a workout, change settings) and new codes show up here.
        </Text>
        {intentStats.length === 0 ? <Text style={styles.muted}>Nothing yet.</Text> : null}
        {intentStats.map((s) => (
          <View key={s.key} style={styles.card}>
            <Row wrap={false}>
              <Text style={[styles.text, styles.flex, { fontWeight: '600' }]}>
                {s.intent ?? '—'} · {s.label}
              </Text>
              <Badge label={`×${s.count}`} color={colors.primary} />
            </Row>
            <Text style={styles.muted}>
              from {s.from} · last {time(s.lastAt)}
            </Text>
            {s.lastData !== undefined && s.lastData !== '' ? (
              <Text style={styles.mono} selectable numberOfLines={6}>
                {json(s.lastData)}
              </Text>
            ) : null}
          </View>
        ))}
      </Section>

      <Section step={4} title="Send to the watch" subtitle="probe intents and RPC methods" initiallyOpen={false}>
        <Text style={styles.muted}>
          Unknown intents may trigger actions on the watch. Known: 20300 to launcher = battery request.
        </Text>
        <Text style={styles.subheading}>App message (msg_recv_ubjson)</Text>
        <Field label="Target app" value={app} onChangeText={setApp} placeholder="launcher" />
        <Field label="Intent" value={intent} onChangeText={setIntent} keyboardType="number-pad" />
        <Field label="Data (JSON)" value={intentData} onChangeText={setIntentData} multiline />
        <Button title="Send intent" disabled={!linked || !app.trim() || !Number.isInteger(Number(intent))} onPress={sendIntent} />

        <Text style={styles.subheading}>RPC method</Text>
        <Field label="Method" value={method} onChangeText={setMethod} placeholder="svc_env_get" />
        <Field label={argsAsHex ? 'Arguments (hex)' : 'Arguments (JSON / text)'} value={methodArgs} onChangeText={setMethodArgs} multiline />
        <Toggle label="Arguments are hex bytes" value={argsAsHex} onChange={setArgsAsHex} />
        <Button title="Call method" disabled={!linked || !method.trim()} onPress={callMethod} />
        {sendError ? <Text style={[styles.text, { color: colors.danger }]}>{sendError}</Text> : null}
      </Section>

      <Section step={5} title="Live feed" subtitle={`${link.feed.length} shown${link.paused ? ' · paused' : ''}`}>
        <Row>
          <Button title={link.paused ? 'Resume' : 'Pause'} small variant="secondary" onPress={() => link.setPaused(!link.paused)} />
          <Button title="Clear" small variant="secondary" onPress={link.clearFeed} />
          <Button title="Export JSON" small variant="secondary" onPress={() => void link.exportSession()} />
        </Row>
        <Toggle label="Show raw frames (hex)" value={showRaw} onChange={setShowRaw} />
        {link.feed.length === 0 ? <Text style={styles.muted}>No traffic yet.</Text> : null}
        {link.feed.map((e) => (
          <FeedRow key={e.id} entry={e} showRaw={showRaw} />
        ))}
      </Section>
    </ScrollView>
  );
}

const KIND_COLOR: Record<FeedEntry['kind'], string> = {
  intent: colors.success,
  request: colors.primary,
  response: colors.muted,
  info: colors.muted,
  error: colors.danger,
};

function FeedRow({ entry, showRaw }: { entry: FeedEntry; showRaw: boolean }) {
  const arrow = entry.dir === 'in' ? '⬅ watch' : entry.dir === 'out' ? '➡ watch' : '•';
  const detail = json(entry.detail);
  return (
    <View style={[local.feedRow, { borderLeftColor: KIND_COLOR[entry.kind] }]}>
      <Text style={styles.muted}>
        {time(entry.at)} {arrow}
      </Text>
      <Text style={[styles.text, { fontWeight: '600', color: entry.kind === 'error' ? colors.danger : colors.text }]}>{entry.title}</Text>
      {detail ? (
        <Text style={styles.mono} selectable numberOfLines={8}>
          {detail}
        </Text>
      ) : null}
      {showRaw && entry.hex ? (
        <Text style={[styles.mono, { color: colors.muted }]} selectable>
          {entry.hex}
        </Text>
      ) : null}
    </View>
  );
}

const local = StyleSheet.create({
  screen: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 48, gap: 12 },
  feedRow: { borderLeftWidth: 3, paddingLeft: 8, paddingVertical: 4, gap: 2 },
});
