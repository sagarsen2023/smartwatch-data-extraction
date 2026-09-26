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
