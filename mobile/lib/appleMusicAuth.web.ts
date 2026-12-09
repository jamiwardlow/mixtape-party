// Web half of Apple Music linking: MusicKit JS v3 from Apple's CDN (#243). authorize() opens a
// popup, so it must run straight from a button press; popups and in-app browsers can block it.
export const appleMusicSupported = true;

const SDK = 'https://js-cdn.music.apple.com/musickit/v3/musickit.js';

type MusicKitInstance = { authorize(): Promise<string | undefined>; isAuthorized?: boolean; unauthorize?(): Promise<unknown> };
type MusicKitGlobal = { configure(c: { developerToken: string; app: { name: string; build: string; icon?: string } }): Promise<MusicKitInstance> };

let loading: Promise<MusicKitGlobal> | null = null;

function loadMusicKit(): Promise<MusicKitGlobal> {
  const w = globalThis as unknown as { MusicKit?: MusicKitGlobal };
  const ready = () => typeof w.MusicKit?.configure === 'function';
  if (ready()) return Promise.resolve(w.MusicKit!);
  loading ??= new Promise((resolve, reject) => {
    // window.MusicKit can exist as a stub with no configure() before the SDK finishes; wait until it's real.
    const poll = setInterval(() => ready() && (clearInterval(poll), resolve(w.MusicKit!)), 50);
    setTimeout(() => {
      clearInterval(poll);
      if (!ready()) {
        loading = null;
        reject(new Error('MusicKit JS did not initialise'));
      }
    }, 15000);
    // Metro's web shim defines process = {env} with no versions; MusicKit reads process.versions.node and throws
    // halfway through loading, leaving MusicKit without configure(). null makes it skip that branch.
    const proc = (globalThis as { process?: { versions?: unknown } }).process;
    if (proc && proc.versions === undefined) proc.versions = null;
    const s = document.createElement('script');
    s.src = SDK;
    s.async = true;
    s.onerror = () => {
      clearInterval(poll);
      loading = null; // allow a retry
      reject(new Error('MusicKit JS failed to load'));
    };
    document.head.appendChild(s);
  });
  return loading;
}

let prepared: { developerToken: string; music: MusicKitInstance } | null = null;

/** Loads and configures MusicKit ahead of the click, so authorize() still has the user gesture its popup needs. */
export async function prepareAppleMusic(developerToken: string): Promise<void> {
  if (prepared?.developerToken === developerToken) return;
  const MusicKit = await loadMusicKit();
  prepared = { developerToken, music: await MusicKit.configure({ developerToken, app: { name: 'Mixtape Party', build: '1', icon: 'https://mixtape-party.com/apple-music-icon.png' } }) };
}

/** MusicKit keeps its own copy of the token in the browser and authorize() can hand back a dead one; drop it before a relink. */
export async function resetAppleMusicAuth(): Promise<void> {
  const music = prepared?.music;
  if (music?.isAuthorized) await music.unauthorize?.().catch(() => {});
}

export async function authorizeAppleMusic(developerToken: string): Promise<string | null> {
  await prepareAppleMusic(developerToken); // no-op when already prepared on mount
  return (await prepared!.music.authorize()) || null;
}

/** Throws when it can't tell; `status` is set when Apple answered (401/403 means the token is dead). */
export async function appleMusicSubscribed(userToken: string, developerToken: string): Promise<boolean> {
  const res = await fetch('https://api.music.apple.com/v1/me/account?meta=subscription', {
    headers: { Authorization: `Bearer ${developerToken}`, 'Music-User-Token': userToken },
  });
  if (!res.ok) throw Object.assign(new Error(`Apple Music ${res.status}`), { status: res.status });
  const body = (await res.json()) as { meta?: { subscription?: { active?: boolean } } };
  return body.meta?.subscription?.active === true;
}
