import { router } from 'expo-router';
import { useState } from 'react';
import { ScrollView, StyleSheet, Text } from 'react-native';
import { SafeAreaView } from 'react-native-safe-area-context';

import {
  ConnectionSection,
  LinkSection,
  defaultConnectSettings,
  toConnectionOptions,
  type ConnectSettings,
} from '@/components/ble/ConnectionSection';
import { DiagnosticsSection } from '@/components/ble/DiagnosticsSection';
import { GattExplorer } from '@/components/ble/GattExplorer';
import { KnownDevicesSection, ScanSection } from '@/components/ble/ScanSection';
import { AdapterSection, PermissionsSection } from '@/components/ble/SetupSections';
import { StreamSection } from '@/components/ble/StreamSection';
import { Button, colors } from '@/components/ble/ui';
import { useBleContext } from '@/hooks/BleProvider';

export default function Index() {
  const ble = useBleContext();
  const [connectSettings, setConnectSettings] = useState<ConnectSettings>(defaultConnectSettings);

  const connect = (deviceId: string) =>
    void ble.connect(deviceId, toConnectionOptions(connectSettings), connectSettings.autoDiscover);

  return (
    <SafeAreaView style={styles.safe} edges={['top', 'left', 'right']}>
      <ScrollView contentContainerStyle={styles.content} keyboardShouldPersistTaps="handled">
        <Text style={styles.title}>Smartwatch BLE Explorer</Text>
        <Text style={styles.subtitle}>
          Work through the steps in order: grant permissions, scan, connect, then monitor characteristics to see what
          your watch streams.
        </Text>

        <Button title="Open watch data link (Classic SPP) →" onPress={() => router.push('/watch')} />
        <Text style={[styles.subtitle, { marginTop: 6 }]}>
          For watches that stream over Classic Bluetooth serial instead of BLE (Noise Pro 6 Max and other RT-Thread
          watches): connects, handshakes and decodes every message.
        </Text>

        <Button title="Open live monitor →" onPress={() => router.push('/monitor')} />
        <Text style={[styles.subtitle, { marginTop: 6 }]}>
          Only incoming Bluetooth data, auto-subscribed to everything the connected device can stream.
        </Text>

        <PermissionsSection ble={ble} />
        <AdapterSection ble={ble} />
        <ScanSection ble={ble} onConnect={connect} />
        <KnownDevicesSection ble={ble} onConnect={connect} />
        <ConnectionSection ble={ble} settings={connectSettings} onChangeSettings={setConnectSettings} />
        <LinkSection ble={ble} />
        <GattExplorer ble={ble} />
        <StreamSection ble={ble} />
        <DiagnosticsSection ble={ble} />
      </ScrollView>
    </SafeAreaView>
  );
}

const styles = StyleSheet.create({
  safe: { flex: 1, backgroundColor: colors.bg },
  content: { padding: 16, paddingBottom: 48 },
  title: { fontSize: 24, fontWeight: '800', color: colors.text },
  subtitle: { fontSize: 13, color: colors.muted, marginTop: 4, marginBottom: 16 },
});
