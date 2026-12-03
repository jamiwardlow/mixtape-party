import { createContext, useContext, useEffect, useState, type PropsWithChildren } from 'react';
import { fetchApi } from './api';
import { unregisterPushToken } from './pushToken';
import { deviceStorage, type SessionStorage } from './storage';

const TOKEN_KEY = 'session_token';
const INVITE_KEY = 'pending_invite_code';

export interface Profile {
  id: string;
  email: string;
  /** Optional and nullable for good: sign-up doesn't require one and older accounts have none, so
   *  every screen that shows a player still needs its `?? 'A player'` fallback (#81). */
  displayName?: string | null;
  /** Path (with a cache-busting ?v=) served by the authenticated GET /accounts/:id/avatar; null when unset. */
  avatarUrl?: string | null;
  /** Free text, e.g. "she/her · JAH-mee"; null when unset (#176). */
  pronouns?: string | null;
  aboutMe?: string | null;
  /** Where the player opens playlists; null until they choose (#240). */
  listenOn?: 'youtube_music' | 'apple_music' | null;
}

interface SessionContextValue {
  token: string | null;
  profile: Profile | null;
  isLoading: boolean;
  signIn: (token: string) => Promise<void>;
  signOut: () => Promise<void>;
  refreshProfile: () => Promise<void>;
  /**
   * Persisted, not in-memory: Google sign-in navigates the whole page away and back, and a magic
   * link opens a fresh page load, so an in-memory code is gone by the time /home tries the
   * auto-join — and the user lands on an empty shelf with no idea the join was dropped.
   *
   * ponytail: a magic link opened in a *different* browser than it was requested from still loses
   * the code. Fixing that means carrying the invite code in the emailed link itself; not worth it
   * until someone reports it.
   */
  pendingInviteCode: string | null;
  setPendingInviteCode: (code: string | null) => void;
}

const SessionContext = createContext<SessionContextValue | null>(null);

export function SessionProvider({ children, storage = deviceStorage }: PropsWithChildren<{ storage?: SessionStorage }>) {
  const [token, setToken] = useState<string | null>(null);
  const [profile, setProfile] = useState<Profile | null>(null);
  const [isLoading, setIsLoading] = useState(true);
  const [pendingInviteCode, setPendingInviteCodeState] = useState<string | null>(null);

  function setPendingInviteCode(code: string | null): void {
    setPendingInviteCodeState(code);
    void storage.set(INVITE_KEY, code);
  }

  async function loadProfile(currentToken: string): Promise<void> {
    const res = await fetchApi('/accounts/me', { token: currentToken });
    if (res.ok) setProfile(await res.json());
  }

  useEffect(() => {
    (async () => {
      setPendingInviteCodeState(await storage.get(INVITE_KEY));
      const stored = await storage.get(TOKEN_KEY);
      if (stored) {
        setToken(stored);
        // Offline launch: fetch rejects. Keep the stored token and go on with no profile; the
        // offline banner explains, and refreshProfile fills it in later. Never leave isLoading
        // true, since the root layout renders nothing until it clears (the blank white screen).
        await loadProfile(stored).catch(() => {});
      }
      setIsLoading(false);
    })();
  }, []);

  async function signIn(newToken: string): Promise<void> {
    await storage.set(TOKEN_KEY, newToken);
    setToken(newToken);
    await loadProfile(newToken);
  }

  async function signOut(): Promise<void> {
    // Clearing storage alone leaves the token valid server-side for its full TTL (#64), so tell the
    // API to revoke it. Deliberately not awaited: this is wired to a button and the API cold-starts
    // in seconds on Cloud Run, so awaiting would leave the UI signed-in that long.
    //
    // ponytail: best effort, so a sign-out made offline never revokes. A retry queue is the fix if
    // that matters; the local clear below happens either way.
    // The push-token removal goes first: it needs the session token the revoke is about to kill.
    if (token) {
      void unregisterPushToken(token);
      void fetchApi('/sessions', { method: 'DELETE', token }).catch(() => {});
    }
    await storage.set(TOKEN_KEY, null);
    // Goes with the session: a code left behind outlives the account that opened the invite, and
    // the next person to sign in on this browser would silently auto-join their league.
    setPendingInviteCode(null);
    setToken(null);
    setProfile(null);
  }

  async function refreshProfile(): Promise<void> {
    // The save it follows already succeeded; a failed re-read just leaves the old profile up.
    if (token) await loadProfile(token).catch(() => {});
  }

  return (
    <SessionContext.Provider
      value={{ token, profile, isLoading, signIn, signOut, refreshProfile, pendingInviteCode, setPendingInviteCode }}
    >
      {children}
    </SessionContext.Provider>
  );
}

export function useSession(): SessionContextValue {
  const ctx = useContext(SessionContext);
  if (!ctx) throw new Error('useSession must be used within a SessionProvider');
  return ctx;
}
