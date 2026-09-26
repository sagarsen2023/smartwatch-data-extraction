import { Platform, Text, View } from 'react-native';
import { State } from 'react-native-ble-plx';

import type { UseBle } from '@/hooks/useBle';

import { Badge, Button, KeyValue, Row, Section, colors, styles } from './ui';

const STATE_COLORS: Record<State, string> = {
  [State.PoweredOn]: colors.success,
  [State.PoweredOff]: colors.danger,
  [State.Unauthorized]: colors.danger,
  [State.Unsupported]: colors.danger,
  [State.Resetting]: colors.warn,
  [State.Unknown]: colors.muted,
};

export function PermissionsSection({ ble }: { ble: UseBle }) {
  const { permissions } = ble;
  return (
    <Section
      step={1}
      title="Permissions"
      subtitle="Android 12+: BLUETOOTH_SCAN, BLUETOOTH_CONNECT, location"
      right={
        permissions ? (
          <Badge label={permissions.granted ? 'granted' : 'denied'} color={permissions.granted ? colors.success : colors.danger} />
        ) : null
      }>
      <Button title="Request Bluetooth permissions" onPress={() => void ble.requestPermissions()} />
      {permissions
        ? Object.entries(permissions.results).map(([name, result]) => (
            <KeyValue key={name} k={name.replace('android.permission.', '')} v={result} />
          ))
        : null}
      {permissions && !permissions.granted ? (
        <Text style={styles.muted}>
          If a permission shows never_ask_again, enable it manually in system Settings → Apps → Permissions.
        </Text>
      ) : null}
    </Section>
  );
}

export function AdapterSection({ ble }: { ble: UseBle }) {
  return (
    <Section
      step={2}
      title="Bluetooth adapter"
      subtitle="state() · onStateChange() · enable() / disable()"
      right={<Badge label={ble.bleState} color={STATE_COLORS[ble.bleState]} />}>
      <Row>
        <Button title="Refresh state" variant="secondary" small onPress={() => void ble.refreshState()} />
        {Platform.OS === 'android' ? (
          <>
            <Button title="Enable" variant="secondary" small onPress={() => void ble.enableBluetooth()} />
            <Button title="Disable" variant="secondary" small onPress={() => void ble.disableBluetooth()} />
          </>
        ) : null}
      </Row>
      {Platform.OS === 'android' ? (
        <Text style={styles.muted}>
          enable()/disable() are deprecated by ble-plx and do nothing on Android 13+. Turn Bluetooth on from quick
          settings instead.
        </Text>
      ) : null}
      {ble.bleState === State.Unauthorized ? (
        <View style={styles.codeBlock}>
          <Text style={styles.text}>Bluetooth is unauthorized — grant permissions in step 1.</Text>
        </View>
      ) : null}
    </Section>
  );
}
