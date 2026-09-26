import { createContext, useContext, type ReactNode } from 'react';

import { useBle, type UseBle } from './useBle';

const BleContext = createContext<UseBle | null>(null);

/** Holds one shared useBle() instance so every screen sees the same connection, stream and state. */
export function BleProvider({ children }: { children: ReactNode }) {
  const ble = useBle();
  return <BleContext.Provider value={ble}>{children}</BleContext.Provider>;
}

export function useBleContext(): UseBle {
  const ble = useContext(BleContext);
  if (!ble) throw new Error('useBleContext must be used inside <BleProvider>');
  return ble;
}
