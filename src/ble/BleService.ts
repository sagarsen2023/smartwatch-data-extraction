import { PermissionsAndroid, Platform, type Permission } from 'react-native';
import {
  BleError,
  BleErrorCode,
  BleManager,
  ConnectionPriority,
  LogLevel,
  State,
  type BleManagerOptions,
  type Characteristic,
  type ConnectionOptions,
  type Descriptor,
  type Device,
  type ScanOptions,
  type Service,
  type Subscription,
  type UUID,
} from 'react-native-ble-plx';

export interface GattCharacteristicNode {
  characteristic: Characteristic;
  descriptors: Descriptor[];
}

export interface GattServiceNode {
  service: Service;
  characteristics: GattCharacteristicNode[];
}

export type PermissionResults = Record<string, string>;

export type SubscriptionType = 'notification' | 'indication';

const reverseLookup = (obj: Record<string, number>) =>
  Object.fromEntries(Object.entries(obj).map(([name, code]) => [code, name])) as Record<number, string>;

const ERROR_CODE_NAMES = reverseLookup(BleErrorCode as unknown as Record<string, number>);

/** Turns a BleError (or anything thrown) into a readable one-line message. */
export function describeError(error: unknown): string {
  if (error instanceof BleError) {
    const name = ERROR_CODE_NAMES[error.errorCode] ?? 'Unknown';
    const extras = [
      error.attErrorCode != null && `ATT ${error.attErrorCode}`,
      error.androidErrorCode != null && `Android ${error.androidErrorCode}`,
      error.iosErrorCode != null && `iOS ${error.iosErrorCode}`,
    ].filter(Boolean);
    return `${name} (${error.errorCode}): ${error.reason ?? error.message}${extras.length ? ` [${extras.join(', ')}]` : ''}`;
  }
  return error instanceof Error ? error.message : String(error);
}

export const isCancellation = (error: unknown) =>
  error instanceof BleError && error.errorCode === BleErrorCode.OperationCancelled;

export const monitorKey = (deviceId: string, serviceUUID: UUID, characteristicUUID: UUID) =>
  `${deviceId}|${serviceUUID}|${characteristicUUID}`.toLowerCase();

/**
 * Thin, typed wrapper around a single ble-plx BleManager.
 *
 * ble-plx must only ever have one BleManager instance, so this is a lazy singleton:
 * call BleService.get() everywhere. Every method maps 1:1 to a BleManager capability,
 * plus a few conveniences (permissions, full GATT discovery, monitor bookkeeping).
 */
export class BleService {
  private static instance: BleService | null = null;

  static get(options?: BleManagerOptions): BleService {
    if (!BleService.instance) BleService.instance = new BleService(options);
    return BleService.instance;
  }

  readonly manager: BleManager;
  private monitors = new Map<string, Subscription>();
  private scanning = false;

  private constructor(options?: BleManagerOptions) {
    this.manager = new BleManager(options);
  }

  // ---------------------------------------------------------------------------
  // 1. Permissions (Android runtime permissions; iOS prompts on first use)
  // ---------------------------------------------------------------------------

  private requiredPermissions(): Permission[] {
    const apiLevel = typeof Platform.Version === 'number' ? Platform.Version : parseInt(Platform.Version, 10);
    const { PERMISSIONS } = PermissionsAndroid;
    return apiLevel >= 31
      ? [PERMISSIONS.BLUETOOTH_SCAN, PERMISSIONS.BLUETOOTH_CONNECT, PERMISSIONS.ACCESS_FINE_LOCATION]
      : [PERMISSIONS.ACCESS_FINE_LOCATION];
  }

  /** Checks permissions silently and only shows the system prompt if something is missing. */
  async ensurePermissions(): Promise<boolean> {
    if (Platform.OS !== 'android') return true;
    const checks = await Promise.all(this.requiredPermissions().map((p) => PermissionsAndroid.check(p)));
    return checks.every(Boolean) || (await this.requestPermissions()).granted;
  }

  async requestPermissions(): Promise<{ granted: boolean; results: PermissionResults }> {
    if (Platform.OS !== 'android') return { granted: true, results: { ios: 'handled by system prompt' } };

    const { RESULTS } = PermissionsAndroid;
    const results = await PermissionsAndroid.requestMultiple(this.requiredPermissions());
    return {
      granted: Object.values(results).every((r) => r === RESULTS.GRANTED),
      results: results as PermissionResults,
    };
  }

  // ---------------------------------------------------------------------------
  // 2. Adapter state & logging
  // ---------------------------------------------------------------------------

  state(): Promise<State> {
    return this.manager.state();
  }

  onStateChange(listener: (state: State) => void, emitCurrentState = true): Subscription {
    return this.manager.onStateChange(listener, emitCurrentState);
  }

  /** Resolves once the adapter is PoweredOn (or rejects after `timeoutMs`). */
  waitForPoweredOn(timeoutMs = 10_000): Promise<void> {
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => {
        sub.remove();
        reject(new Error(`Bluetooth not powered on within ${timeoutMs} ms`));
      }, timeoutMs);
      const sub = this.manager.onStateChange((state) => {
        if (state === State.PoweredOn) {
          clearTimeout(timer);
          sub.remove();
          resolve();
        }
      }, true);
    });
  }

  /** Android only. Deprecated by ble-plx and a no-op on Android 13+ (API 33). */
  enable(transactionId?: string): Promise<BleManager> {
    return this.manager.enable(transactionId);
  }

  /** Android only. Deprecated by ble-plx and a no-op on Android 13+ (API 33). */
  disable(transactionId?: string): Promise<BleManager> {
    return this.manager.disable(transactionId);
  }

  setLogLevel(level: LogLevel): Promise<LogLevel> {
    return this.manager.setLogLevel(level);
  }

  logLevel(): Promise<LogLevel> {
    return this.manager.logLevel();
  }

  /** Cancels any pending operation started with this transaction id (it rejects with OperationCancelled). */
  cancelTransaction(transactionId: string): Promise<void> {
    return this.manager.cancelTransaction(transactionId);
  }

  // ---------------------------------------------------------------------------
  // 3. Scanning
  // ---------------------------------------------------------------------------

  get isScanning(): boolean {
    return this.scanning;
  }

  /**
   * Starts scanning. Only one scan can run at a time; starting a new one replaces the old one.
   * @param serviceUUIDs only report devices advertising these services (null = everything)
   */
  async startScan(
    onDevice: (device: Device) => void,
    onError: (error: BleError) => void,
    serviceUUIDs: UUID[] | null = null,
    options: ScanOptions | null = null,
  ): Promise<void> {
    if (this.scanning) await this.stopScan();
    this.scanning = true;
    await this.manager.startDeviceScan(serviceUUIDs, options, (error, device) => {
      if (error) {
        this.scanning = false;
        onError(error);
        return;
      }
      if (device) onDevice(device);
    });
  }

  async stopScan(): Promise<void> {
    this.scanning = false;
    await this.manager.stopDeviceScan();
  }

  // ---------------------------------------------------------------------------
  // 4. Known / system devices
  // ---------------------------------------------------------------------------

  /** Devices already known to the OS/manager by identifier (no scan needed). */
  devices(deviceIds: string[]): Promise<Device[]> {
    return this.manager.devices(deviceIds);
  }

  /** Devices connected to the phone (possibly by another app) that expose the given services. */
  connectedDevices(serviceUUIDs: UUID[]): Promise<Device[]> {
    return this.manager.connectedDevices(serviceUUIDs);
  }

  // ---------------------------------------------------------------------------
  // 5. Connection
  // ---------------------------------------------------------------------------

  connect(deviceId: string, options?: ConnectionOptions): Promise<Device> {
    return this.manager.connectToDevice(deviceId, options);
  }

  /** Disconnects, or cancels a connection attempt that is still pending. */
  async disconnect(deviceId: string): Promise<Device> {
    this.stopMonitorsForDevice(deviceId);
    return this.manager.cancelDeviceConnection(deviceId);
  }

  isConnected(deviceId: string): Promise<boolean> {
    return this.manager.isDeviceConnected(deviceId);
  }

  onDisconnected(deviceId: string, listener: (error: BleError | null, device: Device | null) => void): Subscription {
    return this.manager.onDeviceDisconnected(deviceId, (error, device) => {
      this.stopMonitorsForDevice(deviceId);
      listener(error, device);
    });
  }

  // ---------------------------------------------------------------------------
  // 6. Link tuning
  // ---------------------------------------------------------------------------

  readRSSI(deviceId: string, transactionId?: string): Promise<Device> {
    return this.manager.readRSSIForDevice(deviceId, transactionId);
  }

  /** Android only (iOS negotiates MTU automatically). Max 517. */
  requestMTU(deviceId: string, mtu: number, transactionId?: string): Promise<Device> {
    return this.manager.requestMTUForDevice(deviceId, mtu, transactionId);
  }

  /** Android only. High = lower latency / more throughput, LowPower = battery friendly. */
  requestConnectionPriority(
    deviceId: string,
    priority: ConnectionPriority,
    transactionId?: string,
  ): Promise<Device> {
    return this.manager.requestConnectionPriorityForDevice(deviceId, priority, transactionId);
  }

  // ---------------------------------------------------------------------------
  // 7. GATT discovery
  // ---------------------------------------------------------------------------

  discoverAll(deviceId: string, transactionId?: string): Promise<Device> {
    return this.manager.discoverAllServicesAndCharacteristicsForDevice(deviceId, transactionId);
  }

  services(deviceId: string): Promise<Service[]> {
    return this.manager.servicesForDevice(deviceId);
  }

  characteristics(deviceId: string, serviceUUID: UUID): Promise<Characteristic[]> {
    return this.manager.characteristicsForDevice(deviceId, serviceUUID);
  }

  descriptors(deviceId: string, serviceUUID: UUID, characteristicUUID: UUID): Promise<Descriptor[]> {
    return this.manager.descriptorsForDevice(deviceId, serviceUUID, characteristicUUID);
  }

  /** Discovers everything and returns the full service → characteristic → descriptor tree. */
  async discoverGattProfile(deviceId: string, transactionId?: string): Promise<GattServiceNode[]> {
    await this.discoverAll(deviceId, transactionId);
    const services = await this.services(deviceId);
    return Promise.all(
      services.map(async (service) => {
        const characteristics = await service.characteristics();
        return {
          service,
          characteristics: await Promise.all(
            characteristics.map(async (characteristic) => ({
              characteristic,
              descriptors: await characteristic.descriptors().catch(() => [] as Descriptor[]),
            })),
          ),
        };
      }),
    );
  }

  // ---------------------------------------------------------------------------
  // 8. Characteristics: read / write / monitor
  // ---------------------------------------------------------------------------

  read(deviceId: string, serviceUUID: UUID, characteristicUUID: UUID, transactionId?: string): Promise<Characteristic> {
    return this.manager.readCharacteristicForDevice(deviceId, serviceUUID, characteristicUUID, transactionId);
  }

  writeWithResponse(
    deviceId: string,
    serviceUUID: UUID,
    characteristicUUID: UUID,
    base64Value: string,
    transactionId?: string,
  ): Promise<Characteristic> {
    return this.manager.writeCharacteristicWithResponseForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      base64Value,
      transactionId,
    );
  }

  writeWithoutResponse(
    deviceId: string,
    serviceUUID: UUID,
    characteristicUUID: UUID,
    base64Value: string,
    transactionId?: string,
  ): Promise<Characteristic> {
    return this.manager.writeCharacteristicWithoutResponseForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      base64Value,
      transactionId,
    );
  }

  /**
   * Subscribes to notifications/indications. Returns the monitor key; calling it again for the
   * same characteristic replaces the previous subscription.
   */
  monitor(
    deviceId: string,
    serviceUUID: UUID,
    characteristicUUID: UUID,
    listener: (error: BleError | null, characteristic: Characteristic | null) => void,
    subscriptionType?: SubscriptionType,
  ): string {
    const key = monitorKey(deviceId, serviceUUID, characteristicUUID);
    this.stopMonitor(key);
    const subscription = this.manager.monitorCharacteristicForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      listener,
      `monitor:${key}`,
      subscriptionType,
    );
    this.monitors.set(key, subscription);
    return key;
  }

  stopMonitor(key: string): void {
    this.monitors.get(key)?.remove();
    this.monitors.delete(key);
  }

  stopMonitorsForDevice(deviceId: string): void {
    const prefix = `${deviceId.toLowerCase()}|`;
    for (const key of [...this.monitors.keys()]) if (key.startsWith(prefix)) this.stopMonitor(key);
  }

  get activeMonitors(): string[] {
    return [...this.monitors.keys()];
  }

  // ---------------------------------------------------------------------------
  // 9. Descriptors
  // ---------------------------------------------------------------------------

  readDescriptor(
    deviceId: string,
    serviceUUID: UUID,
    characteristicUUID: UUID,
    descriptorUUID: UUID,
    transactionId?: string,
  ): Promise<Descriptor> {
    return this.manager.readDescriptorForDevice(deviceId, serviceUUID, characteristicUUID, descriptorUUID, transactionId);
  }

  /** Note: writing the CCCD (0x2902) is rejected on Android — use monitor() instead. */
  writeDescriptor(
    deviceId: string,
    serviceUUID: UUID,
    characteristicUUID: UUID,
    descriptorUUID: UUID,
    base64Value: string,
    transactionId?: string,
  ): Promise<Descriptor> {
    return this.manager.writeDescriptorForDevice(
      deviceId,
      serviceUUID,
      characteristicUUID,
      descriptorUUID,
      base64Value,
      transactionId,
    );
  }

  // ---------------------------------------------------------------------------
  // 10. Teardown
  // ---------------------------------------------------------------------------

  /** Destroys the native manager. After this, BleService.get() creates a fresh one. */
  async destroy(): Promise<void> {
    for (const key of [...this.monitors.keys()]) this.stopMonitor(key);
    await this.manager.destroy();
    BleService.instance = null;
  }
}
