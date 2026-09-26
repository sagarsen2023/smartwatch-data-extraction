import { NativeModule, requireOptionalNativeModule } from 'expo';

import type { SystemBluetoothDevice } from './SystemBluetooth.types';

declare class SystemBluetoothModule extends NativeModule<{}> {
  /** True when Bluetooth is on and BLUETOOTH_CONNECT is granted. */
  isAvailable(): boolean;
  /** Paired devices plus every device connected to the phone by any app (GATT, audio, hearing aid). */
  getDevicesAsync(): Promise<SystemBluetoothDevice[]>;
}

// Optional so the JS bundle still loads on a development build made before this module was added.
export default requireOptionalNativeModule<SystemBluetoothModule>('SystemBluetooth');
