
import { useEffect, useRef } from 'react';
import { Platform } from 'react-native';
import { Stack } from 'expo-router';
import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';

import { supabase } from '../lib/supabase';
import {
  registerDeviceToken,
  resetPushLogoutState,
} from '../lib/deviceTokenService';

/* ======================================================
   NOTIFICATION DISPLAY
====================================================== */

if (Platform.OS !== 'web') {
  Notifications.setNotificationHandler({
    handleNotification: async () => ({
      shouldShowBanner: true,
      shouldShowList: true,
      shouldPlaySound: true,
      shouldSetBadge: false,
    }),
  });
}

/* ======================================================
   ANDROID CHANNEL
====================================================== */

async function setupNotificationChannel() {
  if (Platform.OS !== 'android') return;

  await Notifications.setNotificationChannelAsync('default', {
    name: 'TalkTU Notifications',
    importance: Notifications.AndroidImportance.MAX,
    sound: 'default',
    vibrationPattern: [0, 250, 250, 250],
    lightColor: '#FF8F85',
  });
}

const slideUp = {
  presentation: 'fullScreenModal',
  animation: 'slide_from_bottom',
} as const;

/* ======================================================
   ROOT LAYOUT
====================================================== */

export default function RootLayout() {
  const lastRegistrationUserId = useRef<string | null>(null);

  useEffect(() => {
    let registrationTimer: ReturnType<typeof setTimeout> | null = null;
    let mounted = true;

    setupNotificationChannel().catch((error) => {
      console.warn('Notification channel error:', error);
    });

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange((event, session) => {
      if (event === 'SIGNED_OUT') {
        lastRegistrationUserId.current = null;

        if (registrationTimer) {
          clearTimeout(registrationTimer);
          registrationTimer = null;
        }

        resetPushLogoutState();
        return;
      }

      if (
        event !== 'INITIAL_SESSION' &&
        event !== 'SIGNED_IN'
      ) {
        return;
      }

      const userId = session?.user?.id;

      if (!userId || Platform.OS === 'web') {
        return;
      }

      if (lastRegistrationUserId.current === userId) {
        return;
      }

      lastRegistrationUserId.current = userId;

      if (registrationTimer) {
        clearTimeout(registrationTimer);
      }

      // Defer asynchronous Supabase work outside the auth callback.
      registrationTimer = setTimeout(() => {
        registrationTimer = null;

        if (!mounted) return;

        void registerDeviceToken()
          .then((success) => {
            if (
              !success &&
              lastRegistrationUserId.current === userId
            ) {
              lastRegistrationUserId.current = null;
            }
          })
          .catch((error) => {
            console.warn('Push registration error:', error);
            lastRegistrationUserId.current = null;
          });
      }, 0);
    });

    return () => {
      mounted = false;

      if (registrationTimer) {
        clearTimeout(registrationTimer);
      }

      subscription.unsubscribe();
    };
  }, []);

  return (
    <GestureHandlerRootView style={{ flex: 1 }}>
      <Stack screenOptions={{ headerShown: false }}>
        <Stack.Screen
          name="(main)"
          options={{
            gestureEnabled: false,
          }}
        />

        <Stack.Screen
          name="edit-profile"
          options={slideUp}
        />

        <Stack.Screen
          name="preview-profile"
          options={slideUp}
        />

        <Stack.Screen
          name="account-settings"
          options={slideUp}
        />
      </Stack>
    </GestureHandlerRootView>
  );
}
