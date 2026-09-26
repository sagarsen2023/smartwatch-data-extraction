import { useState } from 'react';
import { Pressable, Text, View } from 'react-native';
import type { Characteristic, Descriptor } from 'react-native-ble-plx';

import { monitorKey } from '@/ble/BleService';
import type { ValueFormat } from '@/ble/codec';
import { characteristicName, decodeValue, descriptorName, serviceName, shortUUID } from '@/ble/gatt';
import type { StreamEntry, StreamStats, UseBle } from '@/hooks/useBle';

import { BinaryView } from './BinaryView';
import { Badge, Button, Field, KeyValue, Row, Section, Segmented, Toggle, colors, styles } from './ui';

const FORMAT_OPTIONS: { label: string; value: ValueFormat }[] = [
  { label: 'Hex', value: 'hex' },
  { label: 'UTF-8', value: 'utf8' },
  { label: 'Base64', value: 'base64' },
];

export function DecodedValueView({ uuid, entry }: { uuid: string; entry: StreamEntry | undefined }) {
  if (!entry) return <Text style={styles.muted}>No value yet</Text>;
  const decoded = decodeValue(uuid, entry.base64);
  if (!decoded) return <Text style={styles.muted}>null value</Text>;
  return (
    <View style={styles.codeBlock}>
      {decoded.parsed ? <KeyValue k="decoded" v={decoded.parsed} /> : null}
      <KeyValue k={`hex (${decoded.length} B)`} v={decoded.hex || '(empty)'} />
      {decoded.utf8 ? <KeyValue k="utf-8" v={decoded.utf8} /> : <KeyValue k="ascii" v={decoded.ascii} />}
      {decoded.numeric.length ? <KeyValue k="numeric" v={decoded.numeric.join('  ')} /> : null}
      <KeyValue k="via" v={`${entry.source} @ ${new Date(entry.ts).toLocaleTimeString()}`} />
      <BinaryView base64={entry.base64} />
    </View>
  );
}

function PropertyBadges({ c, monitoring }: { c: Characteristic; monitoring?: string }) {
  return (
    <Row>
      {c.isReadable ? <Badge label="READ" color={colors.primary} /> : null}
      {c.isWritableWithResponse ? <Badge label="WRITE" color={colors.warn} /> : null}
      {c.isWritableWithoutResponse ? <Badge label="WRITE NO RESP" color={colors.warn} /> : null}
      {c.isNotifiable ? <Badge label="NOTIFY" color={colors.success} /> : null}
      {c.isIndicatable ? <Badge label="INDICATE" color={colors.success} /> : null}
      {monitoring ? <Badge label={`● ${monitoring}`} color={colors.danger} /> : null}
    </Row>
  );
}

function DescriptorRow({ ble, descriptor }: { ble: UseBle; descriptor: Descriptor }) {
  const [value, setValue] = useState('');
  const [format, setFormat] = useState<ValueFormat>('hex');
  const deviceId = ble.connectedDevice?.id ?? '';
  const key = `${monitorKey(deviceId, descriptor.serviceUUID, descriptor.characteristicUUID)}|${descriptor.uuid.toLowerCase()}`;
  const isCccd = shortUUID(descriptor.uuid) === '2902';
  return (
    <View style={[styles.card, { backgroundColor: colors.bg }]}>
      <Text style={styles.text}>
        {descriptorName(descriptor.uuid)} <Text style={styles.muted}>({shortUUID(descriptor.uuid)})</Text>
      </Text>
      <DecodedValueView uuid={descriptor.uuid} entry={ble.latestValues[key]} />
      <Row>
        <Button
          title="Read"
          small
          variant="secondary"
          onPress={() => void ble.readDescriptor(descriptor.serviceUUID, descriptor.characteristicUUID, descriptor.uuid)}
        />
      </Row>
      {isCccd ? (
        <Text style={styles.muted}>CCCD writes are blocked by ble-plx on Android — use Notify/Indicate instead.</Text>
      ) : (
        <>
          <Segmented options={FORMAT_OPTIONS} value={format} onChange={setFormat} />
          <Row wrap={false}>
            <View style={styles.flex}>
              <Field placeholder="value" value={value} onChangeText={setValue} />
            </View>
            <Button
              title="Write"
              small
              onPress={() =>
                void ble.writeDescriptor(descriptor.serviceUUID, descriptor.characteristicUUID, descriptor.uuid, value, format)
              }
            />
          </Row>
        </>
      )}
    </View>
  );
}

function rate(stats: StreamStats | undefined) {
  if (!stats || stats.count < 2) return null;
  const seconds = (stats.lastTs - stats.firstTs) / 1000;
  return seconds > 0 ? `${(stats.count / seconds).toFixed(1)} Hz` : null;
}

function CharacteristicCard({
  ble,
  serviceUUID,
  characteristic: c,
  descriptors,
}: {
  ble: UseBle;
  serviceUUID: string;
  characteristic: Characteristic;
  descriptors: Descriptor[];
}) {
  const [value, setValue] = useState('');
  const [format, setFormat] = useState<ValueFormat>('hex');
  const [withResponse, setWithResponse] = useState(c.isWritableWithResponse);
  const [showDescriptors, setShowDescriptors] = useState(false);

  const key = monitorKey(ble.connectedDevice?.id ?? '', serviceUUID, c.uuid);
  const monitoring = ble.monitoring[key];
  const stats = ble.stats[key];
  const writable = c.isWritableWithResponse || c.isWritableWithoutResponse;

  return (
    <View style={styles.card}>
      <Text style={[styles.text, { fontWeight: '600' }]}>{characteristicName(c.uuid)}</Text>
      <Text style={styles.muted} selectable>
        {c.uuid}
      </Text>
      <PropertyBadges c={c} monitoring={monitoring} />
      <DecodedValueView uuid={c.uuid} entry={ble.latestValues[key]} />
      {stats ? (
        <Text style={styles.muted}>
          {stats.count} packets · {stats.bytes} bytes{rate(stats) ? ` · ${rate(stats)}` : ''}
        </Text>
      ) : null}

      <Row>
        {c.isReadable ? (
          <Button title="Read" small onPress={() => void ble.readCharacteristic(serviceUUID, c.uuid)} />
        ) : null}
        {monitoring ? (
          <Button title="Stop monitoring" small variant="danger" onPress={() => ble.stopMonitor(serviceUUID, c.uuid)} />
        ) : (
          <>
            {c.isNotifiable ? (
              <Button title="Notify" small onPress={() => ble.startMonitor(serviceUUID, c.uuid, 'notification')} />
            ) : null}
            {c.isIndicatable ? (
              <Button title="Indicate" small onPress={() => ble.startMonitor(serviceUUID, c.uuid, 'indication')} />
            ) : null}
          </>
        )}
        {descriptors.length ? (
          <Button
            title={`${showDescriptors ? 'Hide' : 'Show'} descriptors (${descriptors.length})`}
            small
            variant="secondary"
            onPress={() => setShowDescriptors((s) => !s)}
          />
        ) : null}
      </Row>

      {writable ? (
        <View style={{ gap: 6 }}>
          <Segmented options={FORMAT_OPTIONS} value={format} onChange={setFormat} />
          {c.isWritableWithResponse && c.isWritableWithoutResponse ? (
            <Toggle label="Write with response" value={withResponse} onChange={setWithResponse} />
          ) : null}
          <Row wrap={false}>
            <View style={styles.flex}>
              <Field
                placeholder={format === 'hex' ? 'e.g. 01 00 FF' : format === 'utf8' ? 'text' : 'AQD/'}
                value={value}
                onChangeText={setValue}
              />
            </View>
            <Button
              title="Write"
              small
              variant="secondary"
              onPress={() => void ble.writeCharacteristic(serviceUUID, c.uuid, value, format, withResponse)}
            />
          </Row>
        </View>
      ) : null}

      {showDescriptors ? descriptors.map((d) => <DescriptorRow key={d.id} ble={ble} descriptor={d} />) : null}
    </View>
  );
}

function ServiceBlock({ ble, node }: { ble: UseBle; node: UseBle['gatt'][number] }) {
  const [open, setOpen] = useState(true);
  const { service, characteristics } = node;
  return (
    <View style={{ gap: 8 }}>
      <Pressable onPress={() => setOpen((o) => !o)}>
        <Row wrap={false}>
          <View style={styles.flex}>
            <Text style={styles.subheading}>
              {open ? '▾' : '▸'} {serviceName(service.uuid)}
            </Text>
            <Text style={styles.muted} selectable>
              {service.uuid}
            </Text>
          </View>
          <Badge label={service.isPrimary ? 'primary' : 'secondary'} />
        </Row>
      </Pressable>
      {open
        ? characteristics.map(({ characteristic, descriptors }) => (
            <CharacteristicCard
              key={characteristic.id}
              ble={ble}
              serviceUUID={service.uuid}
              characteristic={characteristic}
              descriptors={descriptors}
            />
          ))
        : null}
    </View>
  );
}

export function GattExplorer({ ble }: { ble: UseBle }) {
  const monitorCount = Object.keys(ble.monitoring).length;
  return (
    <Section
      step={7}
      title="Services & characteristics"
      subtitle="discover · read · write · monitor · descriptors"
      right={monitorCount ? <Badge label={`${monitorCount} live`} color={colors.danger} /> : null}>
      {ble.gatt.length === 0 ? (
        <Text style={styles.muted}>
          {ble.connectionStatus === 'discovering'
            ? 'Discovering services…'
            : 'Connect to a device and discover its services to explore them here.'}
        </Text>
      ) : (
        <>
          <Row>
            <Button title="Monitor all" small onPress={ble.monitorAll} />
            <Button title="Stop all" small variant="danger" disabled={!monitorCount} onPress={ble.stopAllMonitors} />
            <Button title="Read all readable" small variant="secondary" onPress={() => void ble.readAll()} />
          </Row>
          <Text style={styles.muted}>
            Tip: “Monitor all” subscribes to every notifiable characteristic, then use the watch (start a workout,
            measure heart rate…) and watch which characteristics light up in step 8.
          </Text>
          {ble.gatt.map((node) => (
            <ServiceBlock key={node.service.id} ble={ble} node={node} />
          ))}
        </>
      )}
    </Section>
  );
}
