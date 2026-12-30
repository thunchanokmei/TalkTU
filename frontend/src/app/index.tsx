
import { Redirect } from 'expo-router';

import {
  ActivityIndicator,
  Pressable,
  StyleSheet,
  Text,
  View,
} from 'react-native';

import {
  useAuth,
} from '../features/auth/providers/AuthProvider';

export default function Index() {
  const {
    isInitializing,
    isAuthenticated,
    onboardingStatus,
    onboardingError,
    refreshOnboardingStatus,
  } = useAuth();

  if (
    isInitializing ||
    (
      isAuthenticated &&
      (
        onboardingStatus === 'idle' ||
        onboardingStatus === 'loading'
      )
    )
  ) {
    return (
      <View style={styles.container}>
        <ActivityIndicator
          size="large"
          color="#FF8F85"
        />
      </View>
    );
  }

  if (!isAuthenticated) {
    return <Redirect href="/(auth)/login" />;
  }

  if (onboardingStatus === 'error') {
    return (
      <View style={styles.container}>
        <Text style={styles.errorText}>
          {onboardingError ??
            'Unable to load your profile.'}
        </Text>

        <Pressable
          style={styles.retryButton}
          onPress={() => {
            void refreshOnboardingStatus();
          }}
        >
          <Text style={styles.retryText}>
            Try again
          </Text>
        </Pressable>
      </View>
    );
  }

  if (onboardingStatus === 'complete') {
    return <Redirect href="/swipe" />;
  }

  if (onboardingStatus === 'incomplete') {
    return <Redirect href="/agreement" />;
  }

  return (
    <View style={styles.container}>
      <ActivityIndicator
        size="large"
        color="#FF8F85"
      />
    </View>
  );
}

const styles = StyleSheet.create({
  container: {
    flex: 1,
    backgroundColor: '#FFFFFF',
    alignItems: 'center',
    justifyContent: 'center',
    padding: 24,
  },

  errorText: {
    fontSize: 16,
    color: '#333333',
    textAlign: 'center',
    marginBottom: 20,
  },

  retryButton: {
    backgroundColor: '#FF8F85',
    paddingHorizontal: 24,
    paddingVertical: 12,
    borderRadius: 12,
  },

  retryText: {
    color: '#FFFFFF',
    fontSize: 16,
    fontWeight: '600',
  },
});
