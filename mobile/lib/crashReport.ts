import Constants from 'expo-constants';
import { Platform } from 'react-native';
import { fetchApi } from './api';

/** Sends a crash to the API's logs (POST /client-errors). Never throws: reporting must not crash too. */
export function reportError(error: unknown, extra: { fatal?: boolean; route?: string } = {}): void {
  const e = error instanceof Error ? error : new Error(String(error));
  fetchApi('/client-errors', {
    method: 'POST',
    body: {
      message: e.message,
      stack: e.stack,
      platform: Platform.OS,
      appVersion: `${Constants.expoConfig?.version ?? '?'} (${Constants.nativeBuildVersion ?? '?'})`,
      ...extra,
    },
  }).catch(() => {});
}

/** Reports errors that escape React (event handlers, timers) before React Native's own handler kills the app. */
export function installGlobalErrorReporter(): void {
  if (typeof ErrorUtils === 'undefined') return; // web
  const previous = ErrorUtils.getGlobalHandler();
  ErrorUtils.setGlobalHandler((error, isFatal) => {
    reportError(error, { fatal: !!isFatal });
    previous(error, isFatal);
  });
}
