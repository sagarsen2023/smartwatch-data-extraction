import { useCallback, useEffect, useRef, useState } from 'react';
import { Share } from 'react-native';
import {
  BleError,
  BleErrorCode,
  ConnectionPriority,
  LogLevel,
  State,
  type ConnectionOptions,
  type Device,
  type ScanOptions,
  type Subscription,
  type UUID,
} from 'react-native-ble-plx';

import {
  BleService,
  describeError,
  isCancellation,
  monitorKey,
  type GattServiceNode,
  type PermissionResults,
  type SubscriptionType,
} from '@/ble/BleService';
import { encodeInput, type ValueFormat } from '@/ble/codec';
import SystemBluetooth, { type SystemBluetoothDevice } from '../../modules/system-bluetooth';
import { characteristicName, serviceName, shortUUID } from '@/ble/gatt';

const FLUSH_INTERVAL_MS = 300;
const MAX_STREAM_ENTRIES = 1000;
const MAX_EVENTS = 150;
const MAX_CONNECT_ATTEMPTS = 3;

const delay = (ms: number) => new Promise((resolve) => setTimeout(resolve, ms));

export type ConnectionStatus = 'disconnected' | 'connecting' | 'connected' | 'discovering';

export type StreamSource = 'notify' | 'indicate' | 'read' | 'write' | 'write-no-response' | 'descriptor-read' | 'descriptor-write';

export interface ScannedDevice {
  device: Device;
  firstSeen: number;
  lastSeen: number;
  seenCount: number;
}

export interface StreamEntry {
  id: number;
  ts: number;
  /** Characteristic key (see monitorKey), with "|<descriptorUUID>" appended for descriptors. */
  key: string;
  serviceUUID: UUID;
  characteristicUUID: UUID;
  descriptorUUID?: UUID;
  source: StreamSource;
  base64: string | null;
}

export interface StreamStats {
  count: number;
  bytes: number;
  firstTs: number;
  lastTs: number;
}

export interface BleEvent {
  id: number;
  ts: number;
  level: 'info' | 'warn' | 'error';
  message: string;
}

export interface PendingOp {
  txId: string;
  label: string;
  startedAt: number;
}

export interface ScanParams {
  serviceUUIDs?: UUID[] | null;
  options?: ScanOptions | null;
  /** Automatically stop scanning after this many ms (0 = never). */
  durationMs?: number;
}

const base64ByteLength = (b64: string | null) =>
  b64 ? Math.floor((b64.replace(/=+$/, '').length * 3) / 4) : 0;

/**
 * React hook exposing the whole ble-plx feature set with UI-friendly state:
 * adapter state, permissions, scanning, connection, link tuning, GATT discovery,
 * read / write / monitor, descriptors, transactions, and a recorded data stream.
 */
export function useBle() {
  const [ble, setBle] = useState(() => BleService.get());

  const [bleState, setBleState] = useState<State>(State.Unknown);
  const [logLevel, setLogLevelState] = useState<LogLevel>(LogLevel.None);
  const [permissions, setPermissions] = useState<{ granted: boolean; results: PermissionResults } | null>(null);

  const [isScanning, setIsScanning] = useState(false);
  const [scannedDevices, setScannedDevices] = useState<ScannedDevice[]>([]);
  const [systemDevices, setSystemDevices] = useState<Device[]>([]);
  const [phoneDevices, setPhoneDevices] = useState<SystemBluetoothDevice[]>([]);
  const [phoneDevicesError, setPhoneDevicesError] = useState<string | null>(null);

  const [connectionStatus, setConnectionStatus] = useState<ConnectionStatus>('disconnected');
  const [targetDeviceId, setTargetDeviceId] = useState<string | null>(null);
  const [connectedDevice, setConnectedDevice] = useState<Device | null>(null);
  const [connectError, setConnectError] = useState<string | null>(null);
  const [gatt, setGatt] = useState<GattServiceNode[]>([]);

  const [monitoring, setMonitoring] = useState<Record<string, SubscriptionType>>({});
  const [latestValues, setLatestValues] = useState<Record<string, StreamEntry>>({});
  const [stream, setStream] = useState<StreamEntry[]>([]);
  const [stats, setStats] = useState<Record<string, StreamStats>>({});
  const [events, setEvents] = useState<BleEvent[]>([]);
  const [pending, setPending] = useState<PendingOp[]>([]);

  // High-frequency data is buffered in refs and flushed to state on an interval.
  const scanBuffer = useRef(new Map<string, ScannedDevice>());
  const scanDirty = useRef(false);
  const streamBuffer = useRef<StreamEntry[]>([]);
  const idCounter = useRef(0);
  const scanTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const disconnectSub = useRef<Subscription | null>(null);
  const connectedIdRef = useRef<string | null>(null);
  const connectCancelled = useRef(false);

  // ---------------------------------------------------------------------------
  // Internal helpers
  // ---------------------------------------------------------------------------

  const log = useCallback((level: BleEvent['level'], message: string) => {
    setEvents((prev) => [{ id: ++idCounter.current, ts: Date.now(), level, message }, ...prev].slice(0, MAX_EVENTS));
  }, []);

  const record = useCallback((entry: Omit<StreamEntry, 'id' | 'ts'>) => {
    streamBuffer.current.push({ ...entry, id: ++idCounter.current, ts: Date.now() });
  }, []);

  /** Runs a ble-plx operation with a cancellable transaction id, tracking it as pending and logging the outcome. */
  const runOp = useCallback(
    async <T>(label: string, fn: (transactionId: string) => Promise<T>): Promise<T | undefined> => {
      const txId = `${label}#${++idCounter.current}`;
      setPending((prev) => [...prev, { txId, label, startedAt: Date.now() }]);
      try {
        const result = await fn(txId);
        log('info', `${label} ✓`);
        return result;
      } catch (error) {
        log(isCancellation(error) ? 'warn' : 'error', `${label}: ${describeError(error)}`);
        return undefined;
      } finally {
        setPending((prev) => prev.filter((p) => p.txId !== txId));
      }
    },
    [log],
  );

  const requireDevice = useCallback((): string | null => {
    const id = connectedIdRef.current;
    if (!id) log('warn', 'No device connected');
    return id;
  }, [log]);

  // ---------------------------------------------------------------------------
  // Lifecycle: adapter state subscription + buffer flushing
  // ---------------------------------------------------------------------------

  useEffect(() => {
    const sub = ble.onStateChange((state) => {
      setBleState(state);
      log('info', `Adapter state: ${state}`);
    }, true);
    ble.logLevel().then(setLogLevelState, () => {});
    return () => sub.remove();
  }, [ble, log]);

  useEffect(() => {
    const interval = setInterval(() => {
      if (scanDirty.current) {
        scanDirty.current = false;
        setScannedDevices(
          [...scanBuffer.current.values()].sort((a, b) => (b.device.rssi ?? -999) - (a.device.rssi ?? -999)),
        );
      }
      if (streamBuffer.current.length) {
        const batch = streamBuffer.current;
        streamBuffer.current = [];
        setStream((prev) => [...batch.slice().reverse(), ...prev].slice(0, MAX_STREAM_ENTRIES));
        setLatestValues((prev) => {
          const next = { ...prev };
          for (const e of batch) next[e.key] = e;
          return next;
        });
        setStats((prev) => {
          const next = { ...prev };
          for (const e of batch) {
            const s = next[e.key];
            next[e.key] = {
              count: (s?.count ?? 0) + 1,
              bytes: (s?.bytes ?? 0) + base64ByteLength(e.base64),
              firstTs: s?.firstTs ?? e.ts,
              lastTs: e.ts,
            };
          }
          return next;
        });
      }
    }, FLUSH_INTERVAL_MS);
    return () => clearInterval(interval);
  }, []);

  useEffect(
    () => () => {
      if (scanTimer.current) clearTimeout(scanTimer.current);
      disconnectSub.current?.remove();
      ble.stopScan().catch(() => {});
    },
    [ble],
  );

  // ---------------------------------------------------------------------------
  // 1. Permissions
  // ---------------------------------------------------------------------------

  const requestPermissions = useCallback(async () => {
    try {
      const result = await ble.requestPermissions();
      setPermissions(result);
      log(result.granted ? 'info' : 'warn', `Permissions ${result.granted ? 'granted' : 'NOT granted'}`);
      return result.granted;
    } catch (error) {
      log('error', `Permissions: ${describeError(error)}`);
      return false;
    }
  }, [ble, log]);

  // ---------------------------------------------------------------------------
  // 2. Adapter & manager
  // ---------------------------------------------------------------------------

  const refreshState = useCallback(async () => {
    const state = await ble.state();
    setBleState(state);
    return state;
  }, [ble]);

  const enableBluetooth = useCallback(() => runOp('enable', (tx) => ble.enable(tx)), [ble, runOp]);
  const disableBluetooth = useCallback(() => runOp('disable', (tx) => ble.disable(tx)), [ble, runOp]);

  const setLogLevel = useCallback(
    async (level: LogLevel) => {
      const applied = await ble.setLogLevel(level);
      setLogLevelState(applied);
      log('info', `Native log level: ${applied}`);
    },
    [ble, log],
  );

  const cancelTransaction = useCallback(
    async (txId: string) => {
      await ble.cancelTransaction(txId);
      log('warn', `Cancelled transaction ${txId}`);
    },
    [ble, log],
  );

  const resetState = useCallback(() => {
    connectedIdRef.current = null;
    setConnectedDevice(null);
    setTargetDeviceId(null);
    setConnectionStatus('disconnected');
    setGatt([]);
    setMonitoring({});
  }, []);

  /** Destroys the native BleManager and creates a fresh one. Useful to recover from a stuck stack. */
  const resetManager = useCallback(async () => {
    disconnectSub.current?.remove();
    await ble.destroy();
    resetState();
    setIsScanning(false);
    setBle(BleService.get());
    log('warn', 'BleManager destroyed and recreated');
  }, [ble, log, resetState]);

  // ---------------------------------------------------------------------------
  // 3. Scanning
  // ---------------------------------------------------------------------------

  const stopScan = useCallback(async () => {
    if (scanTimer.current) clearTimeout(scanTimer.current);
    scanTimer.current = null;
    await ble.stopScan();
    setIsScanning(false);
  }, [ble]);

  const startScan = useCallback(
    async ({ serviceUUIDs = null, options = null, durationMs = 15_000 }: ScanParams = {}) => {
      if (bleState !== State.PoweredOn) {
        log('warn', `Cannot scan: adapter is ${bleState}`);
        return;
      }
      try {
        await ble.startScan(
          (device) => {
            const now = Date.now();
            const prev = scanBuffer.current.get(device.id);
            scanBuffer.current.set(device.id, {
              device,
              firstSeen: prev?.firstSeen ?? now,
              lastSeen: now,
              seenCount: (prev?.seenCount ?? 0) + 1,
            });
            scanDirty.current = true;
          },
          (error) => {
            setIsScanning(false);
            log('error', `Scan: ${describeError(error)}`);
          },
          serviceUUIDs,
          options,
        );
        setIsScanning(true);
        log('info', `Scan started${serviceUUIDs?.length ? ` (filter: ${serviceUUIDs.join(', ')})` : ''}`);
        if (scanTimer.current) clearTimeout(scanTimer.current);
        if (durationMs > 0) scanTimer.current = setTimeout(() => void stopScan(), durationMs);
      } catch (error) {
        log('error', `Scan: ${describeError(error)}`);
      }
    },
    [ble, bleState, log, stopScan],
  );

  const clearScanResults = useCallback(() => {
    scanBuffer.current.clear();
    setScannedDevices([]);
  }, []);

  // ---------------------------------------------------------------------------
  // 4. Known / system devices
  // ---------------------------------------------------------------------------

  const fetchKnownDevices = useCallback(
    async (ids: string[]) => {
      const devices = await runOp('devices', () => ble.devices(ids));
      if (devices) setSystemDevices(devices);
    },
    [ble, runOp],
  );

  const fetchConnectedDevices = useCallback(
    async (serviceUUIDs: UUID[]) => {
      const devices = await runOp('connectedDevices', () => ble.connectedDevices(serviceUUIDs));
      if (devices) setSystemDevices(devices);
    },
    [ble, runOp],
  );

  /**
   * Devices paired with or connected to the phone by ANY app or the OS (via the local SystemBluetooth
   * native module). ble-plx cannot see these — it only knows devices this app scanned or connected.
   */
  const refreshPhoneDevices = useCallback(async () => {
    if (!SystemBluetooth) {
      setPhoneDevicesError('SystemBluetooth native module missing — rebuild the development build (Android only)');
      return;
    }
    if (!(await ble.ensurePermissions())) {
      setPhoneDevicesError('Bluetooth permissions not granted — see step 1');
      return;
    }
    try {
      const devices = await SystemBluetooth.getDevicesAsync();
      // Connected first, then by name.
      devices.sort(
        (a, b) =>
          Number(b.connected) - Number(a.connected) ||
          (a.alias ?? a.name ?? a.address).localeCompare(b.alias ?? b.name ?? b.address),
      );
      setPhoneDevices(devices);
      setPhoneDevicesError(null);
    } catch (error) {
      setPhoneDevicesError(describeError(error));
    }
  }, [ble]);

  // ---------------------------------------------------------------------------
  // 5. Connection & discovery
  // ---------------------------------------------------------------------------

  const discover = useCallback(async () => {
    const id = requireDevice();
    if (!id) return;
    setConnectionStatus('discovering');
    const profile = await runOp('discover', (tx) => ble.discoverGattProfile(id, tx));
    if (profile) {
      setGatt(profile);
      const count = profile.reduce((n, s) => n + s.characteristics.length, 0);
      log('info', `Found ${profile.length} services, ${count} characteristics`);
    }
    setConnectionStatus('connected');
  }, [ble, log, requireDevice, runOp]);

  /**
   * Connects with retries. Android often fails the first direct connect with GATT error 133, so we retry,
   * and the final attempt uses autoConnect (slower, but works for devices that ignore direct connects,
   * e.g. a watch that is already connected to its companion app and not advertising).
   */
  const connect = useCallback(
    async (deviceId: string, options?: ConnectionOptions, autoDiscover = true) => {
      setConnectError(null);
      if (!(await ble.ensurePermissions())) {
        const message = 'Bluetooth permissions not granted — see step 1';
        setConnectError(message);
        log('error', message);
        return;
      }
      if (ble.isScanning) await stopScan();
      connectCancelled.current = false;
      setTargetDeviceId(deviceId);
      setConnectionStatus('connecting');

      let device: Device | undefined;
      for (let attempt = 1; attempt <= MAX_CONNECT_ATTEMPTS && !device && !connectCancelled.current; attempt++) {
        const isLast = attempt === MAX_CONNECT_ATTEMPTS;
        const attemptOptions: ConnectionOptions | undefined = isLast
          ? { ...options, autoConnect: true, timeout: Math.max(options?.timeout ?? 0, 30_000) }
          : options;
        log('info', `connect attempt ${attempt}/${MAX_CONNECT_ATTEMPTS}${isLast ? ' (autoConnect)' : ''}…`);
        try {
          device = await ble.connect(deviceId, attemptOptions);
        } catch (error) {
          if (error instanceof BleError && error.errorCode === BleErrorCode.DeviceAlreadyConnected) {
            [device] = await ble.devices([deviceId]);
            break;
          }
          const message = describeError(error);
          setConnectError(message);
          log('error', `connect attempt ${attempt}: ${message}`);
          if (isCancellation(error)) break;
          if (!isLast) await delay(1000 * attempt);
        }
      }

      if (!device || connectCancelled.current) {
        resetState();
        return;
      }
      setConnectError(null);
      log('info', `Connected to ${device.id} (MTU ${device.mtu})`);
      connectedIdRef.current = device.id;
      setConnectedDevice(device);
      setConnectionStatus('connected');

      disconnectSub.current?.remove();
      disconnectSub.current = ble.onDisconnected(device.id, (error) => {
        log(error ? 'error' : 'warn', `Disconnected${error ? `: ${describeError(error)}` : ''}`);
        disconnectSub.current?.remove();
        disconnectSub.current = null;
        resetState();
      });

      if (autoDiscover) await discover();
    },
    [ble, discover, log, resetState, stopScan],
  );

  /** Disconnects the current device or cancels a connection that is still in progress. */
  const disconnect = useCallback(async () => {
    const id = connectedIdRef.current ?? targetDeviceId;
    if (!id) return;
    connectCancelled.current = true;
    await runOp('disconnect', () => ble.disconnect(id));
    resetState();
  }, [ble, resetState, runOp, targetDeviceId]);

  const checkConnected = useCallback(async () => {
    const id = requireDevice();
    if (!id) return;
    const connected = await runOp('isConnected', () => ble.isConnected(id));
    if (connected !== undefined) log('info', `isDeviceConnected → ${connected}`);
  }, [ble, log, requireDevice, runOp]);

  // ---------------------------------------------------------------------------
  // 6. Link tuning
  // ---------------------------------------------------------------------------

  const readRSSI = useCallback(async () => {
    const id = requireDevice();
    if (!id) return;
    const device = await runOp('readRSSI', (tx) => ble.readRSSI(id, tx));
    if (device) {
      setConnectedDevice(device);
      log('info', `RSSI: ${device.rssi} dBm`);
    }
  }, [ble, log, requireDevice, runOp]);

  const requestMTU = useCallback(
    async (mtu: number) => {
      const id = requireDevice();
      if (!id) return;
      const device = await runOp(`requestMTU(${mtu})`, (tx) => ble.requestMTU(id, mtu, tx));
      if (device) {
        setConnectedDevice(device);
        log('info', `Negotiated MTU: ${device.mtu}`);
      }
    },
    [ble, log, requireDevice, runOp],
  );

  const requestConnectionPriority = useCallback(
    async (priority: ConnectionPriority) => {
      const id = requireDevice();
      if (!id) return;
      await runOp(`connectionPriority(${priority})`, (tx) => ble.requestConnectionPriority(id, priority, tx));
    },
    [ble, requireDevice, runOp],
  );

  // ---------------------------------------------------------------------------
  // 7. Characteristics
  // ---------------------------------------------------------------------------

  const readCharacteristic = useCallback(
    async (serviceUUID: UUID, characteristicUUID: UUID) => {
      const id = requireDevice();
      if (!id) return;
      const c = await runOp(`read ${characteristicName(characteristicUUID)}`, (tx) =>
        ble.read(id, serviceUUID, characteristicUUID, tx),
      );
      if (c) {
        record({ key: monitorKey(id, serviceUUID, characteristicUUID), serviceUUID, characteristicUUID, source: 'read', base64: c.value });
      }
    },
    [ble, record, requireDevice, runOp],
  );

  const writeCharacteristic = useCallback(
    async (serviceUUID: UUID, characteristicUUID: UUID, value: string, format: ValueFormat, withResponse: boolean) => {
      const id = requireDevice();
      if (!id) return;
      const base64 = encodeInput(value, format);
      if (base64 == null) {
        log('error', `"${value}" is not valid ${format}`);
        return;
      }
      const label = `write${withResponse ? '' : 'NoResponse'} ${characteristicName(characteristicUUID)}`;
      const result = await runOp(label, (tx) =>
        withResponse
          ? ble.writeWithResponse(id, serviceUUID, characteristicUUID, base64, tx)
          : ble.writeWithoutResponse(id, serviceUUID, characteristicUUID, base64, tx),
      );
      if (result) {
        record({
          key: monitorKey(id, serviceUUID, characteristicUUID),
          serviceUUID,
          characteristicUUID,
          source: withResponse ? 'write' : 'write-no-response',
          base64,
        });
      }
    },
    [ble, log, record, requireDevice, runOp],
  );

  const startMonitor = useCallback(
    (serviceUUID: UUID, characteristicUUID: UUID, type: SubscriptionType = 'notification') => {
      const id = requireDevice();
      if (!id) return;
      const key = monitorKey(id, serviceUUID, characteristicUUID);
      ble.monitor(
        id,
        serviceUUID,
        characteristicUUID,
        (error, c) => {
          if (error) {
            if (!isCancellation(error)) log('error', `monitor ${characteristicName(characteristicUUID)}: ${describeError(error)}`);
            setMonitoring(({ [key]: _removed, ...rest }) => rest);
            return;
          }
          if (c) {
            record({ key, serviceUUID, characteristicUUID, source: type === 'indication' ? 'indicate' : 'notify', base64: c.value });
          }
        },
        type,
      );
      setMonitoring((prev) => ({ ...prev, [key]: type }));
      log('info', `Monitoring ${characteristicName(characteristicUUID)} (${type})`);
    },
    [ble, log, record, requireDevice],
  );

  const stopMonitor = useCallback(
    (serviceUUID: UUID, characteristicUUID: UUID) => {
      const id = requireDevice();
      if (!id) return;
      const key = monitorKey(id, serviceUUID, characteristicUUID);
      ble.stopMonitor(key);
      setMonitoring(({ [key]: _removed, ...rest }) => rest);
      log('info', `Stopped monitoring ${characteristicName(characteristicUUID)}`);
    },
    [ble, log, requireDevice],
  );

  /** Subscribes to every notifiable/indicatable characteristic — the quickest way to see what a device streams. */
  const monitorAll = useCallback(() => {
    const id = connectedIdRef.current;
    if (!id) return;
    const active = new Set(ble.activeMonitors);
    for (const { service, characteristics } of gatt) {
      for (const { characteristic: c } of characteristics) {
        if (active.has(monitorKey(id, service.uuid, c.uuid))) continue;
        if (c.isNotifiable || c.isIndicatable) {
          startMonitor(service.uuid, c.uuid, c.isNotifiable ? 'notification' : 'indication');
        }
      }
    }
  }, [ble, gatt, startMonitor]);

  const stopAllMonitors = useCallback(() => {
    const id = connectedIdRef.current;
    if (id) ble.stopMonitorsForDevice(id);
    setMonitoring({});
    log('info', 'Stopped all monitors');
  }, [ble, log]);

  /** Reads every readable characteristic once, sequentially (GATT allows one operation at a time). */
  const readAll = useCallback(async () => {
    for (const { service, characteristics } of gatt) {
      for (const { characteristic: c } of characteristics) {
        if (c.isReadable) await readCharacteristic(service.uuid, c.uuid);
      }
    }
  }, [gatt, readCharacteristic]);

  // ---------------------------------------------------------------------------
  // 8. Descriptors
  // ---------------------------------------------------------------------------

  const readDescriptor = useCallback(
    async (serviceUUID: UUID, characteristicUUID: UUID, descriptorUUID: UUID) => {
      const id = requireDevice();
      if (!id) return;
      const d = await runOp(`readDescriptor ${shortUUID(descriptorUUID)}`, (tx) =>
        ble.readDescriptor(id, serviceUUID, characteristicUUID, descriptorUUID, tx),
      );
      if (d) {
        record({
          key: `${monitorKey(id, serviceUUID, characteristicUUID)}|${descriptorUUID.toLowerCase()}`,
          serviceUUID,
          characteristicUUID,
          descriptorUUID,
          source: 'descriptor-read',
          base64: d.value,
        });
      }
    },
    [ble, record, requireDevice, runOp],
  );

  const writeDescriptor = useCallback(
    async (serviceUUID: UUID, characteristicUUID: UUID, descriptorUUID: UUID, value: string, format: ValueFormat) => {
      const id = requireDevice();
      if (!id) return;
      const base64 = encodeInput(value, format);
      if (base64 == null) {
        log('error', `"${value}" is not valid ${format}`);
        return;
      }
      const d = await runOp(`writeDescriptor ${shortUUID(descriptorUUID)}`, (tx) =>
        ble.writeDescriptor(id, serviceUUID, characteristicUUID, descriptorUUID, base64, tx),
      );
      if (d) {
        record({
          key: `${monitorKey(id, serviceUUID, characteristicUUID)}|${descriptorUUID.toLowerCase()}`,
          serviceUUID,
          characteristicUUID,
          descriptorUUID,
          source: 'descriptor-write',
          base64,
        });
      }
    },
    [ble, log, record, requireDevice, runOp],
  );

  // ---------------------------------------------------------------------------
  // 9. Recorded data
  // ---------------------------------------------------------------------------

  const clearStream = useCallback(() => {
    streamBuffer.current = [];
    setStream([]);
    setStats({});
    setLatestValues({});
  }, []);

  const clearEvents = useCallback(() => setEvents([]), []);

  /** Shares the captured session (device, GATT map and raw stream) as JSON for offline analysis. */
  const exportSession = useCallback(async () => {
    const payload = {
      exportedAt: new Date().toISOString(),
      device: connectedDevice && {
        id: connectedDevice.id,
        name: connectedDevice.name,
        mtu: connectedDevice.mtu,
        rssi: connectedDevice.rssi,
        manufacturerData: connectedDevice.manufacturerData,
      },
      gatt: gatt.map(({ service, characteristics }) => ({
        uuid: service.uuid,
        name: serviceName(service.uuid),
        characteristics: characteristics.map(({ characteristic: c, descriptors }) => ({
          uuid: c.uuid,
          name: characteristicName(c.uuid),
          readable: c.isReadable,
          writableWithResponse: c.isWritableWithResponse,
          writableWithoutResponse: c.isWritableWithoutResponse,
          notifiable: c.isNotifiable,
          indicatable: c.isIndicatable,
          descriptors: descriptors.map((d) => d.uuid),
        })),
      })),
      stats,
      stream: stream.map(({ ts, serviceUUID, characteristicUUID, descriptorUUID, source, base64 }) => ({
        ts,
        serviceUUID,
        characteristicUUID,
        descriptorUUID,
        source,
        base64,
      })),
    };
    try {
      await Share.share({ title: 'BLE session', message: JSON.stringify(payload, null, 2) });
    } catch (error) {
      log('error', `Export: ${describeError(error)}`);
    }
  }, [connectedDevice, gatt, log, stats, stream]);

  return {
    // state
    bleState,
    logLevel,
    permissions,
    isScanning,
    scannedDevices,
    systemDevices,
    phoneDevices,
    phoneDevicesError,
    connectionStatus,
    targetDeviceId,
    connectedDevice,
    connectError,
    gatt,
    monitoring,
    latestValues,
    stream,
    stats,
    events,
    pending,
    // permissions & adapter
    requestPermissions,
    refreshState,
    enableBluetooth,
    disableBluetooth,
    setLogLevel,
    cancelTransaction,
    resetManager,
    // scanning
    startScan,
    stopScan,
    clearScanResults,
    fetchKnownDevices,
    fetchConnectedDevices,
    refreshPhoneDevices,
    // connection
    connect,
    disconnect,
    checkConnected,
    discover,
    readRSSI,
    requestMTU,
    requestConnectionPriority,
    // characteristics & descriptors
    readCharacteristic,
    writeCharacteristic,
    startMonitor,
    stopMonitor,
    monitorAll,
    stopAllMonitors,
    readAll,
    readDescriptor,
    writeDescriptor,
    // data
    clearStream,
    clearEvents,
    exportSession,
  };
}

export type UseBle = ReturnType<typeof useBle>;
