export type SystemDeviceType = 'classic' | 'le' | 'dual' | 'unknown';

export type SystemProfile = 'GATT' | 'HEADSET' | 'A2DP' | 'HEARING_AID' | 'LE_AUDIO';

export interface SystemBluetoothDevice {
  address: string;
  name: string | null;
  /** User-set name from Android Bluetooth settings (Android 11+). */
  alias: string | null;
  type: SystemDeviceType;
  bonded: boolean;
  /** True when the phone currently has a link to the device, through any app or the OS. */
  connected: boolean;
  /** Profiles the device is connected on right now. "GATT" means some app holds a BLE data connection. */
  profiles: SystemProfile[];
  majorClass: string | null;
}

/** Result of opening a Classic Bluetooth serial (RFCOMM/SPP) link. */
export interface SppConnection {
  address: string;
  name: string | null;
}

export type SppStateEvent =
  | { state: 'connected'; address: string }
  | { state: 'disconnected'; reason: string };

/** Raw bytes received on the SPP link, Base64-encoded. Chunks follow the radio, not message boundaries. */
export interface SppDataEvent {
  data: string;
}
