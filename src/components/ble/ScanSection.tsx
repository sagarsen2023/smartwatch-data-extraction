import { useMemo, useState } from "react";
import { Pressable, Text, View } from "react-native";
import {
  ScanCallbackType,
  ScanMode,
  State,
  type Device,
} from "react-native-ble-plx";

import { classifyAdvertisement, parseAdvertisement } from "@/ble/advertising";
import { base64ToBytes, bytesToHex } from "@/ble/codec";
import { decodeManufacturerData, serviceName } from "@/ble/gatt";
import type { ScannedDevice, UseBle } from "@/hooks/useBle";

import { BinaryView } from "./BinaryView";
import { PhoneDevicesList } from "./PhoneDevicesList";
import {
  Badge,
  Button,
  Field,
  KeyValue,
  Row,
  Section,
  Segmented,
  Toggle,
  colors,
  styles,
} from "./ui";

const MAX_VISIBLE = 50;

const parseList = (text: string) =>
  text
    .split(/[\s,]+/)
    .map((s) => s.trim())
    .filter(Boolean);

function rssiColor(rssi: number | null) {
  if (rssi == null) return colors.muted;
  if (rssi > -60) return colors.success;
  if (rssi > -80) return colors.warn;
  return colors.danger;
}

/** Advertisement details a device broadcasts before any connection. */
export function AdvertisementDetails({ device }: { device: Device }) {
  const manufacturer = decodeManufacturerData(device.manufacturerData);
  return (
    <View style={styles.codeBlock}>
      <KeyValue k="id" v={device.id} />
      <KeyValue
        k="name / local"
        v={`${device.name ?? "—"} / ${device.localName ?? "—"}`}
      />
      <KeyValue k="rssi" v={`${device.rssi ?? "—"} dBm`} />
      <KeyValue k="txPowerLevel" v={device.txPowerLevel ?? "—"} />
      <KeyValue k="connectable" v={String(device.isConnectable ?? "unknown")} />
      <KeyValue k="mtu" v={device.mtu} />
      <KeyValue
        k="serviceUUIDs"
        v={
          device.serviceUUIDs
            ?.map((u) => `${u} (${serviceName(u)})`)
            .join("\n") ?? "—"
        }
      />
      <KeyValue
        k="solicited"
        v={device.solicitedServiceUUIDs?.join("\n") ?? "—"}
      />
      <KeyValue
        k="overflow"
        v={device.overflowServiceUUIDs?.join("\n") ?? "—"}
      />
      <KeyValue
        k="manufacturer"
        v={
          manufacturer
            ? `company ${manufacturer.companyId}\n${manufacturer.payloadHex}`
            : "—"
        }
      />
      <KeyValue
        k="serviceData"
        v={
          device.serviceData
            ? Object.entries(device.serviceData)
                .map(
                  ([uuid, b64]) => `${uuid}: ${bytesToHex(base64ToBytes(b64))}`,
                )
                .join("\n")
            : "—"
        }
      />
      <KeyValue
        k="rawScanRecord"
        v={
          device.rawScanRecord
            ? bytesToHex(base64ToBytes(device.rawScanRecord))
            : "—"
        }
      />
      <RawAdvertisement base64={device.rawScanRecord} />
    </View>
  );
}

/** The raw advertisement packet split into AD structures, each decoded and dumped byte by byte. */
export function RawAdvertisement({ base64 }: { base64: string | null }) {
  const structures = parseAdvertisement(base64);
  if (structures.length === 0) return null;
  return (
    <View style={{ gap: 8, marginTop: 6 }}>
      <Text style={styles.subheading}>
        Raw packet · {structures.length} AD structure
        {structures.length === 1 ? "" : "s"}
      </Text>
      {structures.map((s) => (
        <View key={s.offset} style={{ gap: 4 }}>
          <Text style={[styles.text, { fontWeight: "600" }]}>
            @{s.offset} · type 0x{s.type.toString(16).padStart(2, "0")}{" "}
            {s.typeName} · {s.length} B
          </Text>
          {s.decoded.map((line, i) => (
            <Text key={i} style={styles.mono} selectable>
              {line}
            </Text>
          ))}
          <BinaryView bytes={s.raw} startOffset={s.offset} />
        </View>
      ))}
      <Text style={styles.muted}>
        Byte 0 of each structure is its length, byte 1 its type, the rest is
        data. Multi-byte numbers and UUIDs are little-endian.
      </Text>
    </View>
  );
}

function DeviceRow({
  item,
  onConnect,
  connectDisabled,
}: {
  item: ScannedDevice;
  onConnect: (id: string) => void;
  connectDisabled: boolean;
}) {
  const [expanded, setExpanded] = useState(false);
  const { device } = item;
  return (
    <View style={styles.card}>
      <Pressable onPress={() => setExpanded((e) => !e)}>
        <Row wrap={false}>
          <View style={styles.flex}>
            <Text
              style={[styles.text, { fontWeight: "600" }]}
              numberOfLines={1}
            >
              {device.name ?? device.localName ?? "Unnamed device"}
            </Text>
            <Text style={styles.muted} numberOfLines={1}>
              {device.id} · seen {item.seenCount}×
            </Text>
            <Text
              style={[styles.muted, { color: colors.primary }]}
              numberOfLines={1}
            >
              {classifyAdvertisement(parseAdvertisement(device.rawScanRecord)) ??
                "Unknown advertiser"}
              {device.isConnectable === false ? " · not connectable" : ""}
            </Text>
          </View>
          <Badge
            label={`${device.rssi ?? "?"} dBm`}
            color={rssiColor(device.rssi)}
          />
        </Row>
      </Pressable>
      <Row>
        <Button
          title="Connect"
          small
          disabled={connectDisabled || device.isConnectable === false}
          onPress={() => onConnect(device.id)}
        />
        <Button
          title={expanded ? "Hide details" : "Advertisement"}
          small
          variant="secondary"
          onPress={() => setExpanded((e) => !e)}
        />
      </Row>
      {expanded ? <AdvertisementDetails device={device} /> : null}
    </View>
  );
}

export function ScanSection({
  ble,
  onConnect,
}: {
  ble: UseBle;
  onConnect: (id: string) => void;
}) {
  const [uuidFilter, setUuidFilter] = useState("");
  const [nameFilter, setNameFilter] = useState("");
  const [namedOnly, setNamedOnly] = useState(false);
  const [scanMode, setScanMode] = useState<ScanMode>(ScanMode.LowLatency);
  const [callbackType, setCallbackType] = useState<ScanCallbackType>(
    ScanCallbackType.AllMatches,
  );
  const [allowDuplicates, setAllowDuplicates] = useState(true);
  const [legacyScan, setLegacyScan] = useState(false);
  const [duration, setDuration] = useState(15_000);

  const visible = useMemo(() => {
    const q = nameFilter.trim().toLowerCase();
    return ble.scannedDevices.filter(({ device }) => {
      const name = device.name ?? device.localName;
      if (namedOnly && !name) return false;
      return (
        !q ||
        name?.toLowerCase().includes(q) ||
        device.id.toLowerCase().includes(q)
      );
    });
  }, [ble.scannedDevices, nameFilter, namedOnly]);

  const start = () => {
    const uuids = parseList(uuidFilter);
    void ble.startScan({
      serviceUUIDs: uuids.length ? uuids : null,
      options: { scanMode, callbackType, allowDuplicates, legacyScan },
      durationMs: duration,
    });
  };

  return (
    <Section
      step={3}
      title="Scan for devices"
      subtitle="startDeviceScan() · stopDeviceScan() · ScanOptions"
      right={
        ble.isScanning ? (
          <Badge label="scanning…" color={colors.primary} />
        ) : null
      }
    >
      <Field
        label="Service UUID filter (optional, comma separated)"
        placeholder="e.g. 180d, 6e400001-b5a3-f393-e0a9-e50e24dcca9e"
        value={uuidFilter}
        onChangeText={setUuidFilter}
      />
      <Text style={styles.label}>Scan mode (Android)</Text>
      <Segmented
        value={scanMode}
        onChange={setScanMode}
        options={[
          { label: "Opportunistic", value: ScanMode.Opportunistic },
          { label: "Low power", value: ScanMode.LowPower },
          { label: "Balanced", value: ScanMode.Balanced },
          { label: "Low latency", value: ScanMode.LowLatency },
        ]}
      />
      <Text style={styles.label}>Callback type (Android)</Text>
      <Segmented
        value={callbackType}
        onChange={setCallbackType}
        options={[
          { label: "All matches", value: ScanCallbackType.AllMatches },
          { label: "First match", value: ScanCallbackType.FirstMatch },
          { label: "Match lost", value: ScanCallbackType.MatchLost },
        ]}
      />
      <Text style={styles.label}>Auto-stop after</Text>
      <Segmented
        value={duration}
        onChange={setDuration}
        options={[
          { label: "5 s", value: 5_000 },
          { label: "15 s", value: 15_000 },
          { label: "30 s", value: 30_000 },
          { label: "60 s", value: 60_000 },
          { label: "Never", value: 0 },
        ]}
      />
      <Toggle
        label="allowDuplicates (live RSSI updates; iOS)"
        value={allowDuplicates}
        onChange={setAllowDuplicates}
      />
      <Toggle
        label="legacyScan (Android 8+, BLE 4 advertisements only)"
        value={legacyScan}
        onChange={setLegacyScan}
      />
      <Row>
        {ble.isScanning ? (
          <Button
            title="Stop scan"
            variant="danger"
            onPress={() => void ble.stopScan()}
          />
        ) : (
          <Button
            title="Start scan"
            onPress={start}
            disabled={ble.bleState !== State.PoweredOn}
          />
        )}
        <Button
          title="Clear results"
          variant="secondary"
          onPress={ble.clearScanResults}
        />
      </Row>

      <Text style={styles.muted}>
        Nothing showing? Android needs Location turned on to return scan
        results, and silently blocks apps that start more than 5 scans in 30
        seconds. A watch paired with this phone usually stops advertising — use
        step 4 to connect by its MAC address instead.
      </Text>
      <Field
        placeholder="Filter results by name or id"
        value={nameFilter}
        onChangeText={setNameFilter}
      />
      <Toggle
        label="Hide unnamed devices"
        value={namedOnly}
        onChange={setNamedOnly}
      />
      <Text style={styles.muted}>
        {visible.length} shown / {ble.scannedDevices.length} found
        {visible.length > MAX_VISIBLE
          ? ` (showing strongest ${MAX_VISIBLE})`
          : ""}
      </Text>
      {visible.slice(0, MAX_VISIBLE).map((item) => (
        <DeviceRow
          key={item.device.id}
          item={item}
          onConnect={onConnect}
          connectDisabled={ble.connectionStatus !== "disconnected"}
        />
      ))}
    </Section>
  );
}

export function KnownDevicesSection({
  ble,
  onConnect,
}: {
  ble: UseBle;
  onConnect: (id: string) => void;
}) {
  console.log(JSON.stringify(ble.scannedDevices, null, 2));
  
  const [ids, setIds] = useState("");
  const [uuids, setUuids] = useState("180d, 180f, 180a");
  const [mac, setMac] = useState("");
  // Android's getRemoteDevice() rejects lowercase MAC addresses.
  const normalizedMac = mac.trim().toUpperCase().replace(/-/g, ":");
  const macValid = /^([0-9A-F]{2}:){5}[0-9A-F]{2}$/.test(normalizedMac);
  return (
    <Section
      step={4}
      title="Connect without scanning"
      subtitle="connectToDevice(MAC) · devices() · connectedDevices()"
    >
      <PhoneDevicesList ble={ble} onConnect={onConnect} />

      <Text style={styles.subheading}>Connect directly by MAC address</Text>
      <Text style={styles.muted}>
        A watch that is paired with the phone usually stops advertising, so
        scans never show it. On Android you can still connect straight to its
        address, even while its companion app is connected. Find the address in
        Settings → Connected devices → your watch → ⚙ (bottom of the page), or
        in the watch&apos;s About screen / companion app.
      </Text>
      <Field
        label="Watch MAC address"
        placeholder="AA:BB:CC:DD:EE:FF"
        value={mac}
        onChangeText={setMac}
        autoCapitalize="characters"
      />
      <Button
        title="Connect to this address"
        disabled={!macValid || ble.connectionStatus !== "disconnected"}
        onPress={() => onConnect(normalizedMac)}
      />
      {mac && !macValid ? (
        <Text style={[styles.muted, { color: colors.danger }]}>
          Expected 6 hex pairs, e.g. AA:BB:CC:DD:EE:FF
        </Text>
      ) : null}

      <Text style={styles.subheading}>Look up devices this app already knows</Text>
      <Text style={styles.muted}>
        On Android these only return devices this app has scanned or connected
        itself — not devices connected by other apps.
      </Text>
      <Field
        label="Device ids"
        placeholder="AA:BB:CC:DD:EE:FF"
        value={ids}
        onChangeText={setIds}
      />
      <Button
        title="devices(ids)"
        variant="secondary"
        onPress={() => void ble.fetchKnownDevices(parseList(ids))}
      />
      <Field
        label="Service UUIDs (required)"
        value={uuids}
        onChangeText={setUuids}
      />
      <Button
        title="connectedDevices(serviceUUIDs)"
        variant="secondary"
        onPress={() => void ble.fetchConnectedDevices(parseList(uuids))}
      />
      {ble.systemDevices.length === 0 ? (
        <Text style={styles.muted}>No devices returned yet.</Text>
      ) : null}
      {ble.systemDevices.map((device) => (
        <View key={device.id} style={styles.card}>
          <Text style={[styles.text, { fontWeight: "600" }]}>
            {device.name ?? "Unnamed device"}
          </Text>
          <Text style={styles.muted}>{device.id}</Text>
          <Button
            title="Connect"
            small
            disabled={ble.connectionStatus !== "disconnected"}
            onPress={() => onConnect(device.id)}
          />
        </View>
      ))}
    </Section>
  );
}
