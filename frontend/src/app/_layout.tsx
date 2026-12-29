
import { useEffect, useRef } from 'react';
import { Alert, Platform } from 'react-native';

import {
  Stack,
  router,
  useRootNavigationState,
  useSegments,
} from 'expo-router';

import { GestureHandlerRootView } from 'react-native-gesture-handler';
import * as Notifications from 'expo-notifications';

import { supabase } from '../lib/supabase';

import {
  AuthProvider,
  useAuth,
} from '../features/auth/providers/AuthProvider';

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

/* ======================================================
   NOTIFICATION TAP NAVIGATION
====================================================== */

const UUID_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

function isValidUuid(value: unknown): value is string {
  return (
    typeof value === 'string' &&
    UUID_PATTERN.test(value)
  );
}

function NotificationTapNavigation({
  userId,
}: {
  userId: string | null;
}) {
  const response =
    Notifications.useLastNotificationResponse();

  const rootState = useRootNavigationState();
  const segments = useSegments() as string[];

  const handledResponses = useRef(new Set<string>());

  // Wait until the authenticated part of the app is ready.
  const appReady =
    Boolean(rootState?.key) &&
    (
      segments[0] === '(main)' ||
      [
        'edit-profile',
        'preview-profile',
        'account-settings',
      ].includes(segments[0])
    );

  useEffect(() => {
    if (!response || !userId || !appReady) {
      return;
    }

    if (
      response.actionIdentifier !==
      Notifications.DEFAULT_ACTION_IDENTIFIER
    ) {
      return;
    }

    const request = response.notification.request;

    const notificationId =
      request.content.data?.notificationId;

    const responseKey =
      `${request.identifier}:${String(notificationId)}`;

    let cancelled = false;

    const clearResponse = () => {
      try {
        const latest =
          Notifications.getLastNotificationResponse();

        // Do not accidentally clear a newer notification tap.
        if (
          latest?.notification.request.identifier ===
          request.identifier
        ) {
          Notifications.clearLastNotificationResponse();
        }
      } catch (error) {
        console.warn(
          'Clear notification response failed:',
          error
        );
      }
    };

    if (handledResponses.current.has(responseKey)) {
      clearResponse();
      return;
    }

    const finish = () => {
      handledResponses.current.add(responseKey);
      clearResponse();
    };

    const navigateFromNotification = async () => {
      try {
        if (!isValidUuid(notificationId)) {
          finish();
          return;
        }

        // Do not trust targetId and type from Push Payload alone.
        // Read the real notification using the current user's RLS.
        const { data, error } = await supabase
          .from('notifications')
          .select(
            'id, type, target_type, target_id'
          )
          .eq('id', notificationId)
          .eq('recipient_id', userId)
          .maybeSingle();

        if (cancelled) return;

        if (error) throw error;

        if (!data) {
          finish();
          return;
        }

        switch (data.type) {
          case 'new_match':
          case 'new_message': {
            if (
              data.target_type !== 'chat' ||
              !isValidUuid(data.target_id)
            ) {
              finish();
              return;
            }

            router.navigate({
              pathname: '/(main)/chat/[matchId]',
              params: {
                matchId: data.target_id,
              },
            });

            finish();
            return;
          }

          case 'post_like':
          case 'post_comment':
          case 'comment_reply': {
            // Feed resolves the real target through the RPC.
            router.navigate({
              pathname: '/(main)/feed',
              params: {
                notificationId: data.id,
                notificationTapId: request.identifier,
              },
            });

            finish();
            return;
          }

          default:
            finish();
        }
      } catch (error) {
        if (cancelled) return;

        console.warn(
          'Notification navigation failed:',
          error
        );

        Alert.alert(
          'Unable to open notification',
          'Please try again.'
        );

        // Clear the tap response, not the unread database status.
        clearResponse();
      }
    };

    void navigateFromNotification();

    return () => {
      cancelled = true;
    };
  }, [response, userId, appReady]);

  return null;
}

/* ======================================================
   SCREEN TRANSITIONS
====================================================== */

const slideUp = {
  presentation: 'fullScreenModal',
  animation: 'slide_from_bottom',
} as const;

/* ======================================================
   ROOT LAYOUT
====================================================== */

export default function RootLayout() {
  return (
    <AuthProvider>
      <RootNavigator />
    </AuthProvider>
  );
}

function RootNavigator() {
  const lastRegistrationUserId =
    useRef<string | null>(null);

  const {
    userId,
    isInitializing,
    isAuthenticated,
    onboardingStatus,
  } = useAuth();

  const canAccessAuth =
    !isInitializing &&
    !isAuthenticated;

  const canAccessOnboarding =
    !isInitializing &&
    isAuthenticated &&
    onboardingStatus === 'incomplete';

  const canAccessMain =
    !isInitializing &&
    isAuthenticated &&
    onboardingStatus === 'complete';

  const canAccessBio =
    canAccessOnboarding ||
    canAccessMain;

  const notificationUserId =
    canAccessMain ? userId : null;
  useEffect(() => {
    let registrationTimer:
      ReturnType<typeof setTimeout> | null = null;

    let mounted = true;

    setupNotificationChannel().catch((error) => {
      console.warn(
        'Notification channel error:',
        error
      );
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

      if (
        lastRegistrationUserId.current === userId
      ) {
        return;
      }

      lastRegistrationUserId.current = userId;

      if (registrationTimer) {
        clearTimeout(registrationTimer);
      }

      // Keep the existing device token registration logic.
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
            console.warn(
              'Push registration error:',
              error
            );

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

        {/* Entry route: loading, error and redirect */}
        <Stack.Screen name="index" />

        {/* Public routes */}
        <Stack.Screen name="privacy-policy" />
        <Stack.Screen name="terms-of-service" />
        <Stack.Screen name="community-guidelines" />
        <Stack.Screen name="account-deletion" />

        {/* Unauthenticated users only */}
        <Stack.Protected
          guard={canAccessAuth}
          redirectTo="/"
        >
          <Stack.Screen name="(auth)" />
        </Stack.Protected>

        {/* Authenticated users with incomplete onboarding */}
        <Stack.Protected
          guard={canAccessOnboarding}
          redirectTo="/"
        >
          <Stack.Screen name="(onboarding)" />
        </Stack.Protected>

        {/* Shared onboarding and profile editing screens */}
        <Stack.Protected
          guard={canAccessBio}
          redirectTo="/"
        >
          <Stack.Screen name="bio1" />
          <Stack.Screen name="bio2" />
        </Stack.Protected>

        {/* Authenticated users with completed onboarding */}
        <Stack.Protected
          guard={canAccessMain}
          redirectTo="/"
        >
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

          <Stack.Screen name="explore" />
          <Stack.Screen name="filter" />
          <Stack.Screen name="match" />
          <Stack.Screen name="user/[userId]" />
        </Stack.Protected>

      </Stack>


      {Platform.OS !== 'web' && (
        <NotificationTapNavigation
          userId={notificationUserId}
        />
      )}

    </GestureHandlerRootView>
  );
}
