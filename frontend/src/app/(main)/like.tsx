import { useCallback, useEffect, useRef, useState } from 'react';

import {
  ActivityIndicator,
  AppState,
  FlatList,
  Image,
  StyleSheet,
  Text,
  TouchableOpacity,
  useWindowDimensions,
  View,
} from 'react-native';

import { Ionicons } from '@expo/vector-icons';
import { Image as ExpoImage } from 'expo-image';
import { useFocusEffect, useRouter } from 'expo-router';
import { SafeAreaView } from 'react-native-safe-area-context';

import { supabase } from '@/lib/supabase';

import { getMode } from '../../features/onboarding/services/onboardingService';

const LIKE_LOGO = require('../../../assets/images/like.jpeg');

type SwipeMode = 'date' | 'friends';

type GenderIdentity =
  | 'man'
  | 'woman'
  | 'non_binary'
  | 'prefer_not_to_say';

type CandidatePhoto = {
  id: string;
  storage_path: string;
  position: number;
};

type CandidateInterest = {
  id: string;
  name: string;
};

type CandidateLocation = {
  id: number;
  name: string;
};

type IncomingLike = {
  user_id: string;
  display_name: string;
  age: number;
  tu_generation: number;
  bio: string | null;
  height_cm: number | null;
  gender_identity: GenderIdentity | null;
  faculty: string;
  department: string | null;
  photos: CandidatePhoto[];
  interests: CandidateInterest[];
  locations: CandidateLocation[];
};

const LIKE_TABS: { mode: SwipeMode; label: string }[] = [
  { mode: 'friends', label: 'Friend' },
  { mode: 'date', label: 'Date' },
];

const PAGE_SIZE = 20;

// ต้องไม่เกินค่าสูงสุดที่ get_incoming_likes อนุญาต
const MAX_FETCH_LIMIT = 50;

// จำแท็บไว้ระหว่างเปิดหน้าโปรไฟล์ เพราะหลังกดตอบ
// หน้า Like อาจถูกสร้างขึ้นใหม่ และต้องกลับมาที่แท็บเดิม
let tabToRestore: SwipeMode | null = null;

export default function LikeScreen() {
  const router = useRouter();
  const { width } = useWindowDimensions();

  // แท็บที่เลือกอยู่ = โหมดตอนที่เขากด Like เรา
  const [activeTab, setActiveTab] = useState<SwipeMode | null>(
    () => tabToRestore
  );
  const [likes, setLikes] = useState<IncomingLike[]>([]);

  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [error, setError] = useState<string | null>(null);

  const [loadingMore, setLoadingMore] = useState(false);
  const [loadMoreFailed, setLoadMoreFailed] = useState(false);

  // ป้องกันผลลัพธ์จาก request เก่ามาทับข้อมูลใหม่
  const requestIdRef = useRef(0);

  // เช็กว่าผู้ใช้กำลังอยู่หน้า Like หรือไม่
  const isFocusedRef = useRef(false);

  // แท็บของรายการที่แสดงอยู่
  const activeTabRef = useRef<SwipeMode | null>(activeTab);

  // โหมดล่าสุดของผู้ใช้ ใช้เช็กว่าเพิ่งเปลี่ยนโหมดมาหรือไม่
  const userModeRef = useRef<SwipeMode | null>(null);

  // จำนวนแถวที่ดึงจาก server แล้ว ใช้เป็น offset ของหน้าถัดไป
  const fetchedCountRef = useRef(0);
  const hasMoreRef = useRef(false);

  // ป้องกันการโหลดหน้าถัดไปซ้ำ หรือโหลดระหว่าง refresh
  const isReloadingRef = useRef(false);
  const isLoadingMoreRef = useRef(false);

  // เช็กสถานะของแอป
  const appStateRef = useRef(AppState.currentState);

  // --------------------------------------------
  // เปลี่ยนแท็บ และล้างรายการของแท็บเก่า
  // --------------------------------------------
  const showTab = useCallback((tab: SwipeMode) => {
    activeTabRef.current = tab;
    fetchedCountRef.current = 0;
    hasMoreRef.current = false;

    setActiveTab(tab);
    setLikes([]);
    setError(null);
    setLoading(true);
  }, []);

  // --------------------------------------------
  // Load / Refresh Likes
  // --------------------------------------------
  const loadLikes = useCallback(async (isPullRefresh = false) => {
    const requestId = ++requestIdRef.current;

    const isStale = () =>
      requestId !== requestIdRef.current ||
      !isFocusedRef.current;

    // request ใหม่นี้ทำให้การโหลดหน้าถัดไปที่ค้างอยู่ถูกยกเลิก
    isReloadingRef.current = true;
    isLoadingMoreRef.current = false;
    setLoadingMore(false);
    setLoadMoreFailed(false);

    setRefreshing(isPullRefresh);

    // ไม่ล้าง error ตรงนี้ เพื่อไม่ให้ "No likes yet" แวบขึ้นมา
    // จะล้างเมื่อโหลดสำเร็จ หรือเมื่อเปลี่ยนแท็บเท่านั้น
    try {
      const savedMode = await getMode();

      if (isStale()) {
        return;
      }

      if (!savedMode) {
        throw new Error('Unable to determine current mode.');
      }

      // เปิดครั้งแรก หรือผู้ใช้เพิ่งเปลี่ยนโหมด: ไปที่แท็บของโหมดนั้น
      // นอกนั้นให้อยู่แท็บเดิมที่ผู้ใช้เลือกไว้
      const userModeChanged =
        userModeRef.current !== null &&
        userModeRef.current !== savedMode;

      userModeRef.current = savedMode;

      if (
        activeTabRef.current === null ||
        (userModeChanged && activeTabRef.current !== savedMode)
      ) {
        showTab(savedMode);
      }

      const tab = activeTabRef.current ?? savedMode;

      // ดึงเท่าที่เคยโหลดไว้ เพื่อไม่ให้รายการหดเมื่อกลับมาหน้านี้
      const limit = Math.min(
        MAX_FETCH_LIMIT,
        Math.max(PAGE_SIZE, fetchedCountRef.current)
      );

      const rows = await fetchLikes(tab, limit, 0);

      if (isStale()) {
        return;
      }

      fetchedCountRef.current = rows.length;
      hasMoreRef.current = rows.length === limit;

      setLikes(rows);
      setError(null);
    } catch (err) {
      if (isStale()) {
        return;
      }

      console.error('get_incoming_likes error:', err);

      setError(getErrorMessage(err));
    } finally {
      if (!isStale()) {
        isReloadingRef.current = false;
        setLoading(false);
        setRefreshing(false);
      }
    }
  }, [showTab]);

  // --------------------------------------------
  // Load More เมื่อเลื่อนใกล้สุดรายการ
  // --------------------------------------------
  const loadMore = useCallback(async () => {
    const currentTab = activeTabRef.current;

    if (
      !currentTab ||
      !hasMoreRef.current ||
      !isFocusedRef.current ||
      isReloadingRef.current ||
      isLoadingMoreRef.current
    ) {
      return;
    }

    const requestId = requestIdRef.current;

    isLoadingMoreRef.current = true;
    setLoadingMore(true);
    setLoadMoreFailed(false);

    try {
      const rows = await fetchLikes(
        currentTab,
        PAGE_SIZE,
        fetchedCountRef.current
      );

      if (requestId !== requestIdRef.current) {
        return;
      }

      fetchedCountRef.current += rows.length;
      hasMoreRef.current = rows.length === PAGE_SIZE;

      // ถ้ามีไลก์ใหม่ระหว่างเลื่อน แถวจะขยับและอาจได้คนซ้ำ
      setLikes((current) => {
        const existingIds = new Set(
          current.map((item) => item.user_id)
        );

        return [
          ...current,
          ...rows.filter((row) => !existingIds.has(row.user_id)),
        ];
      });
    } catch (err) {
      if (requestId !== requestIdRef.current) {
        return;
      }

      console.error('get_incoming_likes load more error:', err);

      setLoadMoreFailed(true);
    } finally {
      if (requestId === requestIdRef.current) {
        isLoadingMoreRef.current = false;
        setLoadingMore(false);
      }
    }
  }, []);

  // --------------------------------------------
  // Auto Refresh เมื่อเข้าหน้า Like
  // --------------------------------------------
  useFocusEffect(
    useCallback(() => {
      isFocusedRef.current = true;
      tabToRestore = null;

      void loadLikes();

      return () => {
        isFocusedRef.current = false;

        // ยกเลิกผลลัพธ์ของ request ที่ยังไม่เสร็จ
        requestIdRef.current += 1;
      };
    }, [loadLikes])
  );

  // --------------------------------------------
  // Auto Refresh เมื่อกลับเข้าแอป
  // --------------------------------------------
  useEffect(() => {
    const subscription = AppState.addEventListener(
      'change',
      (nextAppState) => {
        const wasInactive =
          appStateRef.current === 'background' ||
          appStateRef.current === 'inactive';

        if (
          wasInactive &&
          nextAppState === 'active' &&
          isFocusedRef.current
        ) {
          void loadLikes();
        }

        appStateRef.current = nextAppState;
      }
    );

    return () => {
      subscription.remove();
    };
  }, [loadLikes]);

  // --------------------------------------------
  // กดแท็บ Friend / Date
  // --------------------------------------------
  const handleTabPress = (tab: SwipeMode) => {
    if (tab === activeTabRef.current) {
      return;
    }

    showTab(tab);
    void loadLikes();
  };

  // --------------------------------------------
  // Pull to Refresh
  // --------------------------------------------
  const handleRefresh = useCallback(() => {
    void loadLikes(true);
  }, [loadLikes]);

  // --------------------------------------------
  // Try Again
  // --------------------------------------------
  const handleRetry = () => {
    if (likes.length === 0) {
      setLoading(true);
      void loadLikes();
    } else {
      void loadLikes(true);
    }
  };

  // --------------------------------------------
  // ความกว้างแท็บ (สูตรเดียวกับหน้า Feed)
  // --------------------------------------------
  const pageWidth =
    width >= 768
      ? Math.min(width - 80, 620)
      : width - 24;

  // --------------------------------------------
  // Card Dimensions
  // --------------------------------------------
  const horizontalPadding = Math.max(24, width * 0.08);
  const gap = Math.max(14, width * 0.04);

  const cardWidth =
    (width - horizontalPadding * 2 - gap) / 2;

  const cardHeight = cardWidth * 1.42;

  // --------------------------------------------
  // Open User Profile
  // --------------------------------------------
  const openProfile = (candidate: IncomingLike) => {
    if (!activeTab) {
      return;
    }

    tabToRestore = activeTab;

    router.push({
      pathname: '/user/[userId]',
      params: {
        userId: candidate.user_id,
        candidate: JSON.stringify(candidate),
        // ตอบกลับในโหมดเดียวกับที่เขากด Like เรา
        mode: activeTab,
        source: 'like',
      },
    });
  };

  return (
    <SafeAreaView
      edges={['top', 'left', 'right']}
      style={styles.screen}
    >
      {/* ส่วนหัวแบบเดียวกับหน้า Feed: พื้นขาวต่อเนื่องกับแท็บ */}
      <View style={styles.header}>
        <Image
          source={LIKE_LOGO}
          style={styles.headerLogo}
          resizeMode="contain"
        />
      </View>

      {/* แท็บ Friend / Date (รูปแบบเดียวกับ Feed / My post) */}
      <View style={[styles.likeTabs, { width: pageWidth }]}>
        {LIKE_TABS.map((tab, index) => {
          const isActive = activeTab === tab.mode;

          return (
            <View key={tab.mode} style={styles.likeTabSlot}>
              {index > 0 ? (
                <View style={styles.likeTabDivider} />
              ) : null}

              <TouchableOpacity
                activeOpacity={0.8}
                accessibilityRole="tab"
                accessibilityState={{ selected: isActive }}
                style={[
                  styles.likeTab,
                  isActive && styles.likeTabActive,
                ]}
                onPress={() => handleTabPress(tab.mode)}
              >
                <Text
                  style={[
                    styles.likeTabText,
                    isActive && styles.likeTabTextActive,
                  ]}
                >
                  {tab.label}
                </Text>
              </TouchableOpacity>
            </View>
          );
        })}
      </View>

      {loading ? (
        <View style={styles.center}>
          <ActivityIndicator
            size="large"
            color="#FF7F87"
          />
        </View>
      ) : (
        <FlatList
          data={likes}
          keyExtractor={(item) => item.user_id}
          numColumns={2}
          columnWrapperStyle={{ gap }}

          // Pull to Refresh
          refreshing={refreshing}
          onRefresh={handleRefresh}
          alwaysBounceVertical
          overScrollMode="always"

          contentContainerStyle={[
            {
              paddingHorizontal: horizontalPadding,
              paddingTop: 16,
              paddingBottom: 24,
              flexGrow: 1,
            },
            likes.length === 0 && {
              justifyContent: 'center',
            },
          ]}

          showsVerticalScrollIndicator={false}

          // โหลดหน้าถัดไป (ถ้าเพิ่งพลาด ให้ผู้ใช้กดลองใหม่เอง)
          onEndReached={() => {
            if (!loadMoreFailed) {
              void loadMore();
            }
          }}
          onEndReachedThreshold={0.5}

          // Refresh พลาด แต่ยังมีรายการเดิมให้ดู
          ListHeaderComponent={
            error && likes.length > 0 ? (
              <TouchableOpacity
                style={styles.errorBanner}
                onPress={handleRetry}
              >
                <Text style={styles.errorText}>{error}</Text>
                <Text style={styles.retryText}>Try again</Text>
              </TouchableOpacity>
            ) : undefined
          }

          ListFooterComponent={
            loadingMore ? (
              <ActivityIndicator
                style={styles.footer}
                color="#FF7F87"
              />
            ) : loadMoreFailed ? (
              <TouchableOpacity
                style={styles.footer}
                onPress={() => void loadMore()}
              >
                <Text style={styles.retryText}>
                  Unable to load more. Tap to try again.
                </Text>
              </TouchableOpacity>
            ) : undefined
          }

          // ทำให้ Refresh ได้แม้ไม่มี Like
          ListEmptyComponent={
            error ? (
              <View style={styles.center}>
                <Text style={styles.errorText}>
                  {error}
                </Text>

                <TouchableOpacity
                  style={styles.retryButton}
                  onPress={handleRetry}
                >
                  <Text style={styles.retryText}>
                    Try again
                  </Text>
                </TouchableOpacity>
              </View>
            ) : (
              <View style={styles.center}>
                <Ionicons
                  name="heart-outline"
                  size={48}
                  color="#FF9A82"
                />

                <Text style={styles.emptyTitle}>
                  No likes yet
                </Text>

                <Text style={styles.emptyText}>
                  {activeTab === 'date'
                    ? 'People who like you in Date mode will appear here.'
                    : 'People who like you in Friend mode will appear here.'}
                </Text>
              </View>
            )
          }

          renderItem={({ item }) => {
            const firstPhoto = item.photos?.[0];

            return (
              <TouchableOpacity
                activeOpacity={0.85}
                style={[
                  styles.card,
                  {
                    width: cardWidth,
                    height: cardHeight,
                  },
                ]}
                onPress={() => openProfile(item)}
              >
                <View style={styles.cardInner}>
                  {firstPhoto?.storage_path ? (
                    <ExpoImage
                      source={{
                        uri: getProfilePhotoUrl(
                          firstPhoto.storage_path
                        ),
                      }}
                      style={styles.photo}
                      contentFit="cover"
                      transition={150}
                    />
                  ) : (
                    <View style={styles.noPhoto}>
                      <Ionicons
                        name="person-outline"
                        size={48}
                        color="#AAAAAA"
                      />
                    </View>
                  )}
                </View>
              </TouchableOpacity>
            );
          }}
        />
      )}
    </SafeAreaView>
  );
}

async function fetchLikes(
  mode: SwipeMode,
  limit: number,
  offset: number
): Promise<IncomingLike[]> {
  const { data, error } = await supabase.rpc(
    'get_incoming_likes',
    {
      p_mode: mode,
      p_limit: limit,
      p_offset: offset,
    }
  );

  if (error) {
    throw error;
  }

  return (data ?? []) as IncomingLike[];
}

// error จาก Supabase อาจเป็น object ธรรมดาที่มี message
// ไม่ใช่ instance ของ Error
function getErrorMessage(err: unknown) {
  if (
    typeof err === 'object' &&
    err !== null &&
    'message' in err &&
    typeof err.message === 'string' &&
    err.message
  ) {
    return err.message;
  }

  return 'Unable to load likes.';
}

function getProfilePhotoUrl(storagePath: string) {
  if (
    storagePath.startsWith('http://') ||
    storagePath.startsWith('https://')
  ) {
    return storagePath;
  }

  return supabase.storage
    .from('profile-photos')
    .getPublicUrl(storagePath)
    .data.publicUrl;
}

const styles = StyleSheet.create({
  screen: {
    flex: 1,
    backgroundColor: '#FFFFFF',
  },

  // ค่าเดียวกับ header และ headerLogo ใน feed.tsx
  header: {
    marginTop: 4,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#FFFFFF',
  },

  headerLogo: {
    width: 160,
    height: 75,
  },

  // แท็บ Friend / Date: ค่าเดียวกับ feedTabs ใน feed.tsx
  likeTabs: {
    height: 49,
    alignSelf: 'center',
    flexDirection: 'row',
    alignItems: 'center',
    backgroundColor: '#FFFFFF',
    borderBottomWidth: StyleSheet.hairlineWidth,
    borderBottomColor: '#DDDDDD',
  },

  likeTabSlot: {
    flex: 1,
    height: '100%',
    flexDirection: 'row',
    alignItems: 'center',
  },

  likeTab: {
    flex: 1,
    height: '100%',
    alignItems: 'center',
    justifyContent: 'center',
  },

  likeTabActive: {
    borderBottomWidth: 2,
    borderBottomColor: '#FF827C',
  },

  likeTabText: {
    fontSize: 13,
    fontWeight: '500',
    color: '#AAAAAA',
  },

  likeTabTextActive: {
    fontWeight: '700',
    color: '#FF827C',
  },

  likeTabDivider: {
    width: StyleSheet.hairlineWidth,
    height: 22,
    backgroundColor: '#E7E7E7',
  },

  center: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    paddingHorizontal: 30,
  },

  card: {
    marginBottom: 16,
    borderRadius: 20,
    backgroundColor: '#F0E4DB',

    shadowColor: '#000000',
    shadowOffset: { width: 0, height: 3 },
    shadowOpacity: 0.25,
    shadowRadius: 5,
    elevation: 5,
  },

  cardInner: {
    flex: 1,
    borderRadius: 20,
    overflow: 'hidden',
  },

  photo: {
    width: '100%',
    height: '100%',
  },

  noPhoto: {
    flex: 1,
    alignItems: 'center',
    justifyContent: 'center',
    backgroundColor: '#EFE7E1',
  },

  errorText: {
    textAlign: 'center',
    color: '#C62828',
  },

  errorBanner: {
    alignItems: 'center',
    gap: 4,
    marginBottom: 16,
    padding: 12,
    borderRadius: 12,
    backgroundColor: '#FFF0A8',
  },

  footer: {
    alignItems: 'center',
    paddingVertical: 16,
  },

  retryButton: {
    marginTop: 14,
    paddingHorizontal: 18,
    paddingVertical: 10,
    borderRadius: 12,
    backgroundColor: '#FFF0A8',
  },

  retryText: {
    fontWeight: '600',
    color: '#333333',
  },

  emptyTitle: {
    marginTop: 12,
    fontSize: 19,
    fontWeight: '700',
    color: '#444444',
  },

  emptyText: {
    marginTop: 5,
    textAlign: 'center',
    color: '#888888',
  },
});
