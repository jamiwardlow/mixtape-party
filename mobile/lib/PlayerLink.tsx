import { router } from 'expo-router';
import type { ReactNode } from 'react';
import { PressScale } from './ui';

/** Wraps a player's name/avatar so tapping it opens their public profile (#177). `removeFrom` (a league id) makes the profile offer the host a Remove button. */
export function PlayerLink({ accountId, removeFrom, children }: { accountId: string; removeFrom?: string; children: ReactNode }) {
  return (
    <PressScale
      accessibilityRole="link"
      onPress={() => router.push({ pathname: '/player/[id]', params: { id: accountId, ...(removeFrom && { removeFrom }) } })}
    >
      {children}
    </PressScale>
  );
}
