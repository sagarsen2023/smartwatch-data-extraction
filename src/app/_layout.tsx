import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

import { BleProvider } from "@/hooks/BleProvider";

export default function RootLayout() {
  return (
    <BleProvider>
      <Stack>
        <Stack.Screen name="index" options={{ headerShown: false }} />
        <Stack.Screen name="monitor" options={{ title: "Live Bluetooth Monitor" }} />
      </Stack>
      <StatusBar style="auto" />
    </BleProvider>
  );
}
