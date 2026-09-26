import { useState } from 'react';
import { Platform, Text } from 'react-native';
import { ConnectionPriority, type ConnectionOptions } from 'react-native-ble-plx';

import type { UseBle } from '@/hooks/useBle';

import { AdvertisementDetails } from './ScanSection';
import { Badge, Button, Field, KeyValue, Row, Section, Toggle, colors, styles } from './ui';

export interface ConnectSettings {
  autoConnect: boolean;
  requestMTU: string;
  timeout: string;
  refreshGatt: boolean;
  autoDiscover: boolean;
}

export const defaultConnectSettings: ConnectSettings = {
  autoConnect: false,
  requestMTU: '',
  timeout: '15000',
  refreshGatt: false,
  autoDiscover: true,
};

export function toConnectionOptions(s: ConnectSettings): ConnectionOptions {
  const mtu = parseInt(s.requestMTU, 10);
  const timeout = parseInt(s.timeout, 10);
  return {
    autoConnect: s.autoConnect,
    ...(mtu > 23 ? { requestMTU: mtu } : null),
    ...(timeout > 0 ? { timeout } : null),
    ...(s.refreshGatt ? { refreshGatt: 'OnConnected' as const } : null),
  };
}

const STATUS_COLORS = {
  disconnected: colors.muted,
  connecting: colors.warn,
  discovering: colors.warn,
  connected: colors.success,
};

export function ConnectionSection({
  ble,
  settings,
  onChangeSettings,
}: {
  ble: UseBle;
  settings: ConnectSettings;
  onChangeSettings: (s: ConnectSettings) => void;
}) {
  const set = <K extends keyof ConnectSettings>(key: K, value: ConnectSettings[K]) =>
    onChangeSettings({ ...settings, [key]: value });
  const { connectedDevice, connectionStatus } = ble;

  return (
    <Section
      step={5}
      title="Connection"
      subtitle="connectToDevice() · cancelDeviceConnection() · onDeviceDisconnected()"
      right={<Badge label={connectionStatus} color={STATUS_COLORS[connectionStatus]} />}>
      <Text style={styles.subheading}>Connection options (applied when you tap Connect)</Text>
      <Toggle
        label="autoConnect (Android: connect whenever device appears; slower)"
        value={settings.autoConnect}
        onChange={(v) => set('autoConnect', v)}
      />
      <Toggle
        label="refreshGatt on connect (Android: clears cached services)"
        value={settings.refreshGatt}
        onChange={(v) => set('refreshGatt', v)}
      />
      <Toggle
        label="Discover services automatically after connecting"
        value={settings.autoDiscover}
        onChange={(v) => set('autoDiscover', v)}
      />
      <Row wrap={false}>
        <Field
          label="requestMTU (Android)"
          placeholder="off"
          keyboardType="number-pad"
          value={settings.requestMTU}
          onChangeText={(v) => set('requestMTU', v)}
          style={{ minWidth: 120 }}
        />
        <Field
          label="timeout ms"
          keyboardType="number-pad"
          value={settings.timeout}
          onChangeText={(v) => set('timeout', v)}
          style={{ minWidth: 120 }}
        />
      </Row>

      {ble.connectError ? (
        <Text style={[styles.text, { color: colors.danger }]} selectable>
          Last connection error: {ble.connectError}
        </Text>
      ) : null}

      {connectionStatus === 'connecting' ? (
        <>
          <Text style={styles.text}>Connecting to {ble.targetDeviceId}…</Text>
          <Button title="Cancel connection attempt" variant="danger" onPress={() => void ble.disconnect()} />
        </>
      ) : null}

      {connectedDevice ? (
        <>
          <Text style={styles.subheading}>{connectedDevice.name ?? connectedDevice.localName ?? 'Connected device'}</Text>
          <AdvertisementDetails device={connectedDevice} />
          <Row>
            <Button title="Disconnect" variant="danger" onPress={() => void ble.disconnect()} />
            <Button title="isDeviceConnected()" variant="secondary" onPress={() => void ble.checkConnected()} />
            <Button title="Re-discover services" variant="secondary" onPress={() => void ble.discover()} />
          </Row>
        </>
      ) : connectionStatus === 'disconnected' ? (
        <Text style={styles.muted}>Not connected. Pick a device in step 3 or 4.</Text>
      ) : null}
    </Section>
  );
}

export function LinkSection({ ble }: { ble: UseBle }) {
  const [mtu, setMtu] = useState('517');
  const device = ble.connectedDevice;
  const isAndroid = Platform.OS === 'android';
  return (
    <Section
      step={6}
      title="Link quality & tuning"
      subtitle="readRSSI() · requestMTU() · requestConnectionPriority()"
      initiallyOpen={false}>
      {!device ? <Text style={styles.muted}>Connect to a device first.</Text> : null}
      <KeyValue k="RSSI" v={device?.rssi != null ? `${device.rssi} dBm` : '—'} />
      <KeyValue k="MTU" v={device ? `${device.mtu} (payload ${device.mtu - 3} bytes)` : '—'} />
      <Button title="Read RSSI" variant="secondary" disabled={!device} onPress={() => void ble.readRSSI()} />

      <Row wrap={false}>
        <Field
          label="MTU (23–517)"
          keyboardType="number-pad"
          value={mtu}
          onChangeText={setMtu}
          style={{ minWidth: 100 }}
        />
        <Button
          title="Request MTU"
          variant="secondary"
          disabled={!device || !isAndroid}
          onPress={() => void ble.requestMTU(parseInt(mtu, 10) || 23)}
        />
      </Row>

      <Text style={styles.label}>Connection priority (Android)</Text>
      <Row>
        <Button
          title="High"
          small
          variant="secondary"
          disabled={!device || !isAndroid}
          onPress={() => void ble.requestConnectionPriority(ConnectionPriority.High)}
        />
        <Button
          title="Balanced"
          small
          variant="secondary"
          disabled={!device || !isAndroid}
          onPress={() => void ble.requestConnectionPriority(ConnectionPriority.Balanced)}
        />
        <Button
          title="Low power"
          small
          variant="secondary"
          disabled={!device || !isAndroid}
          onPress={() => void ble.requestConnectionPriority(ConnectionPriority.LowPower)}
        />
      </Row>
      {!isAndroid ? <Text style={styles.muted}>MTU and priority are negotiated automatically on iOS.</Text> : null}
    </Section>
  );
}
