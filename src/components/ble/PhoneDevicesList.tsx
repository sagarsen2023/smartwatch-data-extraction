import { router } from 'expo-router';
import { useEffect } from 'react';
import { Platform, Text, View } from 'react-native';

import type { UseBle } from '@/hooks/useBle';

import { Badge, Button, Row, colors, styles } from './ui';

/**
 * Devices paired with or connected to the phone at the system level — e.g. a watch connected by its
 * companion app, or earbuds playing audio — with a button to attach this app to them over BLE.
 */
export function PhoneDevicesList({ ble, onConnect }: { ble: UseBle; onConnect: (id: string) => void }) {
  const { refreshPhoneDevices } = ble;

  useEffect(() => {
    if (Platform.OS === 'android') void refreshPhoneDevices();
  }, [refreshPhoneDevices]);

  if (Platform.OS !== 'android') {
    return <Text style={styles.muted}>Listing the phone&apos;s Bluetooth devices is only supported on Android.</Text>;
  }

  const connectedCount = ble.phoneDevices.filter((d) => d.connected).length;

  return (
    <View style={{ gap: 8 }}>
      <Row wrap={false}>
        <Text style={[styles.subheading, styles.flex]}>
          Phone&apos;s Bluetooth devices · {connectedCount} connected
        </Text>
        <Button title="Refresh" small variant="secondary" onPress={() => void refreshPhoneDevices()} />
      </Row>
      {ble.phoneDevicesError ? (
        <Text style={[styles.muted, { color: colors.danger }]}>{ble.phoneDevicesError}</Text>
      ) : null}
      {!ble.phoneDevicesError && ble.phoneDevices.length === 0 ? (
        <Text style={styles.muted}>No paired or connected devices found.</Text>
      ) : null}
      {ble.phoneDevices.map((d) => {
        const bleCapable = d.type !== 'classic';
        const isThisApp = ble.connectedDevice?.id === d.address;
        return (
          <View key={d.address} style={styles.card}>
            <Row wrap={false}>
              <View style={styles.flex}>
                <Text style={[styles.text, { fontWeight: '600' }]} numberOfLines={1}>
                  {d.alias ?? d.name ?? 'Unnamed device'}
                </Text>
                <Text style={styles.muted} selectable>
                  {d.address}
                </Text>
              </View>
              <Badge
                label={d.connected ? 'connected' : 'not connected'}
                color={d.connected ? colors.success : colors.muted}
              />
            </Row>
            <Row>
              <Badge label={d.type === 'le' ? 'BLE' : d.type === 'dual' ? 'Classic + BLE' : d.type} />
              {d.majorClass ? <Badge label={d.majorClass} /> : null}
              {d.bonded ? <Badge label="paired" /> : null}
              {d.profiles.map((p) => (
                <Badge key={p} label={p} color={p === 'GATT' ? colors.primary : colors.muted} />
              ))}
            </Row>
            <Row>
              {isThisApp ? (
                <Text style={[styles.muted, { color: colors.success }]}>Connected in this app</Text>
              ) : bleCapable ? (
                <Button
                  title="Connect over BLE"
                  small
                  disabled={ble.connectionStatus !== 'disconnected'}
                  onPress={() => onConnect(d.address)}
                />
              ) : null}
              {d.bonded && d.type !== 'le' ? (
                <Button
                  title="Open serial data link"
                  small
                  variant="secondary"
                  onPress={() => router.push({ pathname: '/watch', params: { address: d.address } })}
                />
              ) : null}
            </Row>
          </View>
        );
      })}
      <Text style={styles.muted}>
        A GATT badge means some app on the phone holds a BLE data connection to that device. Watches like the Noise
        Pro 6 Max instead stream over Classic Bluetooth serial — use &quot;Open serial data link&quot; for those.
      </Text>
    </View>
  );
}
