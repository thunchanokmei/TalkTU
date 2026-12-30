
import { Platform } from 'react-native';
import * as Notifications from 'expo-notifications';
import Constants from 'expo-constants';

export async function registerForPushNotificationsAsync():
  Promise<string | null> {
  if (Platform.OS === 'web') {
    return null;
  }

  // Android: create channel before obtaining a token
  if (Platform.OS === 'android') {
    await Notifications.setNotificationChannelAsync(
      'default',
      {
        name: 'TalkTU Notifications',
        importance: Notifications.AndroidImportance.MAX,
        sound: 'default',
      }
    );
  }

  // Check notification permission
  const existing =
    await Notifications.getPermissionsAsync();

  let granted = existing.granted;

  if (!granted) {
    const requested =
      await Notifications.requestPermissionsAsync();

    granted = requested.granted;
  }

  if (!granted) {
    return null;
  }

  // Use the EAS project ID
  const projectId =
    Constants.expoConfig?.extra?.eas?.projectId ??
    Constants.easConfig?.projectId;

  if (!projectId) {
    throw new Error('EAS Project ID not found.');
  }

  // Obtain Expo Push Token
  const token =
    await Notifications.getExpoPushTokenAsync({
      projectId,
    });

  return token.data;
}
