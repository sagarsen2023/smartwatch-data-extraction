import { useLocalSearchParams } from 'expo-router';

import { WatchLink } from '@/components/watch/WatchLink';

export default function WatchScreen() {
  const { address } = useLocalSearchParams<{ address?: string }>();
  return <WatchLink initialAddress={address} />;
}
