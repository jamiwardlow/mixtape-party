import { BagelFatOne_400Regular } from '@expo-google-fonts/bagel-fat-one';
import { CourierPrime_400Regular, CourierPrime_700Bold } from '@expo-google-fonts/courier-prime';
import { useFonts } from 'expo-font';
import { Stack, type ErrorBoundaryProps } from 'expo-router';
import { useEffect, useState } from 'react';
import { View } from 'react-native';
import { SafeAreaProvider, useSafeAreaInsets } from 'react-native-safe-area-context';
import { fetchApi, onOfflineChange } from '../lib/api';
import { installGlobalErrorReporter, reportError } from '../lib/crashReport';
import { useTheme } from '../lib/theme';
import { BodyText, ErrorNote, HandText, TapeButton } from '../lib/ui';
import { useOpenTappedNotification } from '../lib/notificationTap';
import { useRegisterPushToken } from '../lib/pushToken';
import { SessionProvider, useSession } from '../lib/session';

installGlobalErrorReporter();

/** Catches any render error below the root: reports it and offers a retry instead of a dead app. */
export function ErrorBoundary({ error, retry }: ErrorBoundaryProps) {
  const t = useTheme();
  useEffect(() => reportError(error), [error]);
  return (
    <View style={{ flex: 1, backgroundColor: t.bg, alignItems: 'center', justifyContent: 'center', padding: 24, gap: 12 }}>
      <HandText>Something went wrong</HandText>
      <BodyText>{"We've been told. Try again, and if it keeps happening, restart the app."}</BodyText>
      <TapeButton title="Try again" onPress={retry} />
    </View>
  );
}

export default function RootLayout() {
  return (
    <SessionProvider>
      <SafeAreaProvider>
        <RootNavigator />
      </SafeAreaProvider>
    </SessionProvider>
  );
}

function RootNavigator() {
  const { token, isLoading } = useSession();
  const [fontsLoaded, fontError] = useFonts({ BagelFatOne_400Regular, CourierPrime_400Regular, CourierPrime_700Bold });

  const signedIn = token !== null;
  // A tap while loading or signed out waits, then routes once the guarded screens exist.
  useOpenTappedNotification(!isLoading && signedIn);
  useRegisterPushToken(token);

  // A font failure falls back to system fonts rather than blocking the app.
  if (isLoading || (!fontsLoaded && !fontError)) return null;

  return (
    <>
    <OfflineBanner />
    <Stack screenOptions={{ headerShown: false }}>
      {/* Anchor: an emptied stack falls back to routeNames[0] (StackRouter.getStateForRouteNamesChange).
          index is the one screen that is never guarded and redirects correctly in both directions, so
          every guard flip lands somewhere sane. Keep it first. Not unstable_settings.initialRouteName:
          that is also the deep-link anchor and would mount index beneath /join/<code>, whose redirect
          would hijack the invite preview. */}
      <Stack.Screen name="index" />
      {/* Always reachable: an invite link should show its preview before gating on sign-up. */}
      <Stack.Screen name="join/index" />
      <Stack.Screen name="join/[code]" />
      {/* Store requirement: public and readable signed out. */}
      <Stack.Screen name="privacy" />
      <Stack.Screen name="terms" />
      <Stack.Screen name="delete-account" />
      <Stack.Screen name="support" />
      <Stack.Protected guard={!signedIn}>
        <Stack.Screen name="sign-in" />
        {/* Signed-out-only: reset-password signs the user in, so it must leave the stack on the flip
            or it resurfaces beneath home and shows again after sign-out (#192). */}
        <Stack.Screen name="reset-password" />
        <Stack.Screen name="forgot-password" />
      </Stack.Protected>
      <Stack.Protected guard={signedIn}>
        <Stack.Screen name="home" />
        <Stack.Screen name="create-league" />
        <Stack.Screen name="account" />
        <Stack.Screen name="favorites" />
        <Stack.Screen name="player/[id]" />
        <Stack.Screen name="league/[leagueId]/index" />
        <Stack.Screen name="league/[leagueId]/schedule" />
        <Stack.Screen name="round/[roundId]/index" />
        <Stack.Screen name="round/[roundId]/submit" />
        <Stack.Screen name="round/[roundId]/guess" />
        <Stack.Screen name="round/[roundId]/results" />
      </Stack.Protected>
    </Stack>
    </>
  );
}

/** Any failed API request shows this until the next one succeeds; screens still show their own errors. */
function OfflineBanner() {
  const [offline, setOffline] = useState(false);
  const { top } = useSafeAreaInsets();
  useEffect(() => onOfflineChange(setOffline), []);
  // iOS fires nothing when airplane mode ends and screens only fetch once, so probe until the API answers.
  useEffect(() => {
    if (!offline) return;
    const t = setInterval(() => fetchApi('/health').catch(() => {}), 3000);
    return () => clearInterval(t);
  }, [offline]);
  if (!offline) return null;
  return (
    <View pointerEvents="none" style={{ position: 'absolute', top: top + 4, left: 16, right: 16, zIndex: 10, alignItems: 'center' }}>
      <ErrorNote>{"You're offline. Check your connection."}</ErrorNote>
    </View>
  );
}
