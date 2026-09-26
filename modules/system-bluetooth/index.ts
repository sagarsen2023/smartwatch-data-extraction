// Re-export the native module. On web, it will be resolved to SystemBluetoothModule.web.ts
// and on native platforms to SystemBluetoothModule.ts
export { default } from './src/SystemBluetoothModule';
export * from './src/SystemBluetooth.types';
