import { NativeModule, requireOptionalNativeModule } from 'expo';

import type { SppConnection, SppDataEvent, SppStateEvent, SystemBluetoothDevice } from './SystemBluetooth.types';

type SystemBluetoothEvents = {
  onSppData: (event: SppDataEvent) => void;
  onSppState: (event: SppStateEvent) => void;
};

declare class SystemBluetoothModule extends NativeModule<SystemBluetoothEvents> {
  /** True when Bluetooth is on and BLUETOOTH_CONNECT is granted. */
  isAvailable(): boolean;
  /** Paired devices plus every device connected to the phone by any app (GATT, audio, hearing aid). */
  getDevicesAsync(): Promise<SystemBluetoothDevice[]>;
  /**
   * Opens a Classic Bluetooth serial link. With `channel` null the RFCOMM channel is looked up via SDP from
   * `uuid` (default: the standard SPP UUID). `secure` reuses the existing pairing.
   */
  sppConnectAsync(address: string, uuid: string | null, channel: number | null, secure: boolean): Promise<SppConnection>;
  sppWriteAsync(base64: string): Promise<void>;
  sppDisconnect(): void;
  sppIsConnected(): boolean;
}

// Optional so the JS bundle still loads on a development build made before this module was added.
export default requireOptionalNativeModule<SystemBluetoothModule>('SystemBluetooth');
