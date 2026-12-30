
import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useRef,
  useState,
  type ReactNode,
} from 'react';

import type { Session } from '@supabase/supabase-js';

import { supabase } from '../../../lib/supabase';

/* ======================================================
   TYPES
====================================================== */

export type OnboardingStatus =
  | 'idle'
  | 'loading'
  | 'incomplete'
  | 'complete'
  | 'error';

type AuthContextValue = {
  session: Session | null;
  userId: string | null;

  isInitializing: boolean;
  isAuthenticated: boolean;

  onboardingStatus: OnboardingStatus;
  isOnboardingComplete: boolean;

  onboardingError: string | null;

  refreshOnboardingStatus: () => Promise<boolean>;
};

type OnboardingState = {
  userId: string | null;
  status: OnboardingStatus;
  error: string | null;
};

/* ======================================================
   CONTEXT
====================================================== */

const AuthContext =
  createContext<AuthContextValue | undefined>(
    undefined
  );

/* ======================================================
   PROVIDER
====================================================== */

export function AuthProvider({
  children,
}: {
  children: ReactNode;
}) {
  const [session, setSession] =
    useState<Session | null>(null);

  const [
    isInitializing,
    setIsInitializing,
  ] = useState(true);

  const [
    onboardingState,
    setOnboardingState,
  ] = useState<OnboardingState>({
    userId: null,
    status: 'idle',
    error: null,
  });

  const mountedRef = useRef(false);

  const currentUserIdRef =
    useRef<string | null>(null);

  const requestIdRef = useRef(0);

  const userId =
    session?.user?.id ?? null;

  /* ====================================================
     AUTH SESSION LISTENER
  ==================================================== */

  useEffect(() => {
    mountedRef.current = true;

    const {
      data: { subscription },
    } = supabase.auth.onAuthStateChange(
      (_event, nextSession) => {
        if (!mountedRef.current) return;

        const nextUserId =
          nextSession?.user?.id ?? null;

        // Invalidate requests from a previous account.
        if (
          currentUserIdRef.current !==
          nextUserId
        ) {
          requestIdRef.current += 1;

          currentUserIdRef.current =
            nextUserId;

          setOnboardingState({
            userId: nextUserId,
            status: nextUserId
              ? 'loading'
              : 'idle',
            error: null,
          });
        }

        setSession(nextSession);
        setIsInitializing(false);
      }
    );

    return () => {
      mountedRef.current = false;
      requestIdRef.current += 1;

      subscription.unsubscribe();
    };
  }, []);

  /* ====================================================
     REFRESH ONBOARDING STATUS
  ==================================================== */

  const refreshOnboardingStatus =
    useCallback(async (): Promise<boolean> => {
      const requestedUserId =
        currentUserIdRef.current;

      if (
        !requestedUserId ||
        !mountedRef.current
      ) {
        return false;
      }

      const requestId =
        ++requestIdRef.current;

      const isCurrentRequest = () =>
        mountedRef.current &&
        requestIdRef.current === requestId &&
        currentUserIdRef.current ===
          requestedUserId;

      setOnboardingState((previous) => ({
        userId: requestedUserId,
        status:
          previous.userId === requestedUserId &&
          (
            previous.status === 'complete' ||
            previous.status === 'incomplete'
          )
            ? previous.status
            : 'loading',
        error: null,
      }));

      try {
        const { data, error } =
          await supabase
            .from('profiles')
            .select('onboarding_completed')
            .eq('id', requestedUserId)
            .maybeSingle();

        if (!isCurrentRequest()) {
          return false;
        }

        if (error) {
          throw error;
        }

        const completed =
          data?.onboarding_completed === true;

        setOnboardingState({
          userId: requestedUserId,
          status: completed
            ? 'complete'
            : 'incomplete',
          error: null,
        });

        return completed;
      } catch (error) {
        if (!isCurrentRequest()) {
          return false;
        }

        console.warn(
          'Unable to load onboarding status:',
          error
        );

        setOnboardingState({
          userId: requestedUserId,
          status: 'error',
          error:
            'Unable to load your profile. Please try again.',
        });

        return false;
      }
    }, []);

  /* ====================================================
     LOAD ONBOARDING WHEN ACCOUNT CHANGES
  ==================================================== */

  useEffect(() => {
    if (isInitializing || !userId) {
      return;
    }

    void refreshOnboardingStatus();
  }, [
    userId,
    isInitializing,
    refreshOnboardingStatus,
  ]);

  /* ====================================================
     DERIVED STATE
  ==================================================== */

  const onboardingStatus: OnboardingStatus =
    !userId
      ? 'idle'
      : onboardingState.userId !== userId
        ? 'loading'
        : onboardingState.status;

  const onboardingError =
    onboardingState.userId === userId
      ? onboardingState.error
      : null;

  const value: AuthContextValue = {
    session,
    userId,

    isInitializing,
    isAuthenticated: Boolean(userId),

    onboardingStatus,

    isOnboardingComplete:
      onboardingStatus === 'complete',

    onboardingError,

    refreshOnboardingStatus,
  };

  return (
    <AuthContext.Provider value={value}>
      {children}
    </AuthContext.Provider>
  );
}

/* ======================================================
   HOOK
====================================================== */

export function useAuth(): AuthContextValue {
  const context = useContext(AuthContext);

  if (!context) {
    throw new Error(
      'useAuth must be used within AuthProvider.'
    );
  }

  return context;
}
