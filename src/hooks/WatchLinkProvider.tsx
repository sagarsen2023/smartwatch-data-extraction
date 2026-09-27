import { createContext, useContext, type ReactNode } from 'react';

import { useWatchLink, type UseWatchLink } from './useWatchLink';

const WatchLinkContext = createContext<UseWatchLink | null>(null);

/** Keeps the watch's serial link alive across screens (navigating away does not drop it). */
export function WatchLinkProvider({ children }: { children: ReactNode }) {
  const link = useWatchLink();
  return <WatchLinkContext.Provider value={link}>{children}</WatchLinkContext.Provider>;
}

export function useWatchLinkContext(): UseWatchLink {
  const link = useContext(WatchLinkContext);
  if (!link) throw new Error('useWatchLinkContext must be used inside <WatchLinkProvider>');
  return link;
}
