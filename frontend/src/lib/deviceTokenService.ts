
import { Platform } from 'react-native';
import AsyncStorage from '@react-native-async-storage/async-storage';

import { supabase } from './supabase';
import {
  registerForPushNotificationsAsync,
} from './registerPushNotifications';

const STORAGE_KEY = '@talktu/registered_push_token_v1';

type RegisteredDevice = {
  userId: string;
  token: string;
};

let registrationPromise: Promise<boolean> | null = null;
let logoutInProgress = false;

/* ======================================================
   REGISTRATION STATE
====================================================== */

export function resetPushLogoutState() {
  logoutInProgress = false;
}

/* ======================================================
   LOCAL TOKEN
====================================================== */

async function getStoredDevice(): Promise<RegisteredDevice | null> {
  const value = await AsyncStorage.getItem(STORAGE_KEY);

  if (!value) return null;

  try {
    const stored = JSON.parse(value) as RegisteredDevice;

    if (
      typeof stored.userId !== 'string' ||
      typeof stored.token !== 'string'
    ) {
      return null;
    }

    return stored;
  } catch {
    return null;
  }
}

/* ======================================================
   REGISTER DEVICE
====================================================== */

async function performRegistration(): Promise<boolean> {
  if (Platform.OS === 'web' || logoutInProgress) {
    return false;
  }

  try {
    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (userError || !user || logoutInProgress) {
      return false;
    }

    const previous = await getStoredDevice();

    // Never transfer a stored token between accounts.
    if (previous && previous.userId !== user.id) {
      console.warn(
        'Push token still belongs to another account.'
      );
      return false;
    }

    const token = await registerForPushNotificationsAsync();

    if (!token || logoutInProgress) {
      return false;
    }

    // Verify the account has not changed during registration.
    const {
      data: { user: currentUser },
    } = await supabase.auth.getUser();

    if (
      !currentUser ||
      currentUser.id !== user.id ||
      logoutInProgress
    ) {
      return false;
    }

    const platform = Platform.OS === 'ios'
      ? 'ios'
      : 'android';

    const { error } = await supabase
      .from('device_tokens')
      .upsert(
        {
          user_id: user.id,
          token,
          platform,
          updated_at: new Date().toISOString(),
        },
        {
          onConflict: 'token',
        }
      );

    if (error) {
      console.warn(
        'Push token registration failed:',
        error.message
      );
      return false;
    }

    await AsyncStorage.setItem(
      STORAGE_KEY,
      JSON.stringify({
        userId: user.id,
        token,
      })
    );

    if (previous && previous.token !== token) {
      const { error: cleanupError } = await supabase
        .from('device_tokens')
        .delete()
        .eq('user_id', user.id)
        .eq('token', previous.token);

      if (cleanupError) {
        console.warn(
          'Previous push token cleanup failed:',
          cleanupError.message
        );
      }
    }

    return true;
  } catch (error) {
    console.warn('Device registration error:', error);
    return false;
  }
}

export function registerDeviceToken(): Promise<boolean> {
  if (logoutInProgress) {
    return Promise.resolve(false);
  }

  // Avoid overlapping registrations.
  if (registrationPromise) {
    return registrationPromise;
  }

  registrationPromise = performRegistration().finally(() => {
    registrationPromise = null;
  });

  return registrationPromise;
}

/* ======================================================
   UNREGISTER CURRENT DEVICE
====================================================== */

export async function unregisterDeviceToken(): Promise<boolean> {
  if (Platform.OS === 'web') return true;

  // Prevent new registrations while logging out.
  logoutInProgress = true;

  try {
    // Finish any registration already in progress.
    if (registrationPromise) {
      await registrationPromise.catch(() => false);
    }

    const stored = await getStoredDevice();

    if (!stored) return true;

    const {
      data: { user },
      error: userError,
    } = await supabase.auth.getUser();

    if (
      userError ||
      !user ||
      stored.userId !== user.id
    ) {
      return false;
    }

    const { error } = await supabase
      .from('device_tokens')
      .delete()
      .eq('user_id', user.id)
      .eq('token', stored.token);

    if (error) {
      console.warn(
        'Push token removal failed:',
        error.message
      );
      return false;
    }

    await AsyncStorage.removeItem(STORAGE_KEY);

    return true;
  } catch (error) {
    console.warn('Device token cleanup error:', error);
    return false;
  }
}
