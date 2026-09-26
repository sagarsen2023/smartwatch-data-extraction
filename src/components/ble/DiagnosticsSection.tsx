import { useState } from 'react';
import { Text, View } from 'react-native';
import { LogLevel } from 'react-native-ble-plx';

import type { UseBle } from '@/hooks/useBle';

import { Button, Field, Row, Section, Segmented, colors, styles } from './ui';

const LEVEL_COLORS = { info: colors.muted, warn: colors.warn, error: colors.danger };

export function DiagnosticsSection({ ble }: { ble: UseBle }) {
  const [txId, setTxId] = useState('');
  return (
    <Section
      step={9}
      title="Transactions, logs & manager"
      subtitle="cancelTransaction() · setLogLevel() · destroy()"
      initiallyOpen={false}>
      <Text style={styles.subheading}>Pending transactions</Text>
      {ble.pending.length === 0 ? <Text style={styles.muted}>None</Text> : null}
      {ble.pending.map((op) => (
        <Row key={op.txId} wrap={false}>
          <Text style={[styles.mono, styles.flex]} numberOfLines={1}>
            {op.txId} (since {new Date(op.startedAt).toLocaleTimeString()})
          </Text>
          <Button title="Cancel" small variant="danger" onPress={() => void ble.cancelTransaction(op.txId)} />
        </Row>
      ))}
      <Row wrap={false}>
        <View style={styles.flex}>
          <Field placeholder="transaction id, e.g. monitor:<key>" value={txId} onChangeText={setTxId} />
        </View>
        <Button title="Cancel tx" small variant="secondary" disabled={!txId} onPress={() => void ble.cancelTransaction(txId)} />
      </Row>

      <Text style={styles.subheading}>Native log level (view in adb logcat / Xcode)</Text>
      <Segmented
        value={ble.logLevel}
        onChange={(level) => void ble.setLogLevel(level)}
        options={Object.values(LogLevel).map((level) => ({ label: level, value: level }))}
      />

      <Text style={styles.subheading}>BleManager</Text>
      <Text style={styles.muted}>
        Destroys the native manager (closing all connections and subscriptions) and creates a new one. Use it if the
        Bluetooth stack gets stuck.
      </Text>
      <Button title="Destroy & recreate BleManager" variant="danger" onPress={() => void ble.resetManager()} />

      <Row wrap={false}>
        <Text style={[styles.subheading, styles.flex]}>Event log</Text>
        <Button title="Clear" small variant="secondary" onPress={ble.clearEvents} />
      </Row>
      {ble.events.length === 0 ? <Text style={styles.muted}>No events yet.</Text> : null}
      {ble.events.map((e) => (
        <Text key={e.id} style={[styles.mono, { color: LEVEL_COLORS[e.level] }]} selectable>
          {new Date(e.ts).toLocaleTimeString()} {e.message}
        </Text>
      ))}
    </Section>
  );
}
