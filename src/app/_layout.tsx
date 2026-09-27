import { Stack } from "expo-router";
import { StatusBar } from "expo-status-bar";

import { BleProvider } from "@/hooks/BleProvider";
import { WatchLinkProvider } from "@/hooks/WatchLinkProvider";

export default function RootLayout() {
  return (
    <BleProvider>
      <WatchLinkProvider>
        <Stack>
          <Stack.Screen name="index" options={{ headerShown: false }} />
          <Stack.Screen name="monitor" options={{ title: "Live Bluetooth Monitor" }} />
          <Stack.Screen name="watch" options={{ title: "Watch Data Link" }} />
        </Stack>
        <StatusBar style="auto" />
      </WatchLinkProvider>
    </BleProvider>
  );
}
