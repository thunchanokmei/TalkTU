import { supabase } from '../../../lib/supabase';

export type NotificationBadgeState = {
  like: boolean;
  feed: boolean;
  myPosts: boolean;
};

type BadgeNotificationType =
  | 'new_match'
  | 'post_like'
  | 'post_comment'
  | 'comment_reply';

// แจ้ง Component ภายในแอปเมื่อมีการเปลี่ยนสถานะการอ่าน
const badgeListeners = new Set<() => void>();

type NotificationBadgeSnapshot = {
  has_match: boolean;
  has_reply: boolean;
  unread_post_ids: string[];
};

async function getBadgeSnapshot(): Promise<NotificationBadgeSnapshot> {
  const { data, error } = await supabase.rpc(
    'get_notification_badge_state'
  );

  if (error) throw error;

  const snapshot = data?.[0];

  return {
    has_match: snapshot?.has_match ?? false,
    has_reply: snapshot?.has_reply ?? false,
    unread_post_ids: snapshot?.unread_post_ids ?? [],
  };
}

export function subscribeToNotificationBadgeChanges(
  listener: () => void
): () => void {
  badgeListeners.add(listener);
  return () => {
    badgeListeners.delete(listener);
  };
}

function notifyNotificationBadgeChanges(): void {
  badgeListeners.forEach((listener) => listener());
}

export async function getNotificationBadges(): Promise<NotificationBadgeState> {
  const snapshot = await getBadgeSnapshot();

  const myPosts =
    snapshot.unread_post_ids.length > 0;

  return {
    like: snapshot.has_match,
    feed: myPosts || snapshot.has_reply,
    myPosts,
  };
}

async function markTypesAsRead(types: BadgeNotificationType[]): Promise<void> {
  const { data, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;

  const userId = data.user?.id;
  if (!userId) return;

  const { error } = await supabase.from('notifications')
    .update({ read_at: new Date().toISOString() })
    .eq('recipient_id', userId)
    .in('type', types)
    .is('read_at', null);

  if (error) throw error;

  notifyNotificationBadgeChanges();
}

export async function markMatchesAsSeen() {
  return markTypesAsRead(['new_match']);
}

export async function markMyPostsAsSeen() {
  return markTypesAsRead(['post_like', 'post_comment']);
}

export async function markRepliesAsSeen() {
  return markTypesAsRead(['comment_reply']);
}


/* ======================================================
   UNREAD POST IDS
====================================================== */

export async function getUnreadPostIds(): Promise<string[]> {
  const snapshot = await getBadgeSnapshot();

  return snapshot.unread_post_ids;
}

/* ======================================================
   MARK POST AS SEEN
====================================================== */

export async function markPostAsSeen(
  postId: string
): Promise<void> {
  const { data, error: authError } =
    await supabase.auth.getUser();

  if (authError) throw authError;

  const userId = data.user?.id;

  if (!userId) return;

  const { error } = await supabase
    .from('notifications')
    .update({
      read_at: new Date().toISOString(),
    })
    .eq('recipient_id', userId)
    .eq('target_type', 'post')
    .eq('target_id', postId)
    .in('type', ['post_like', 'post_comment'])
    .is('read_at', null);

  if (error) throw error;

  notifyNotificationBadgeChanges();
}


/* ======================================================
   MARK FEED NOTIFICATION AS READ
====================================================== */

export async function markFeedNotificationAsRead(
  notificationId: string
): Promise<void> {
  const { data, error: authError } =
    await supabase.auth.getUser();

  if (authError) throw authError;

  const userId = data.user?.id;

  if (!userId) return;

  const { error } = await supabase
    .from('notifications')
    .update({
      read_at: new Date().toISOString(),
    })
    .eq('id', notificationId)
    .eq('recipient_id', userId)
    .in('type', [
      'post_like',
      'post_comment',
      'comment_reply',
    ])
    .is('read_at', null);

  if (error) throw error;

  notifyNotificationBadgeChanges();
}


/* ======================================================
   GET NOTIFICATION POST TARGET
====================================================== */

export type NotificationPostTarget = {
  post_id: string;
  comment_id: string | null;
};

export async function getNotificationPostTarget(
  notificationId: string
): Promise<NotificationPostTarget | null> {
  const { data, error } = await supabase.rpc(
    'get_notification_post_target',
    {
      p_notification_id: notificationId,
    }
  );

  if (error) throw error;

  const target = data?.[0];

  if (!target) {
    return null;
  }

  return target as NotificationPostTarget;
}


/* ======================================================
   MARK CHAT NOTIFICATIONS AS SEEN
====================================================== */

export async function markChatNotificationsAsSeen(
  matchId: string
): Promise<void> {
  const { data, error: authError } =
    await supabase.auth.getUser();

  if (authError) throw authError;

  const userId = data.user?.id;

  if (!userId) return;

  const { error } = await supabase
    .from('notifications')
    .update({
      read_at: new Date().toISOString(),
    })
    .eq('recipient_id', userId)
    .eq('target_type', 'chat')
    .eq('target_id', matchId)
    .in('type', [
      'new_match',
      'new_message',
    ])
    .is('read_at', null);

  if (error) throw error;

  notifyNotificationBadgeChanges();
}

export async function markRepliesForLoadedCommentsAsSeen(
  commentIds: string[]
): Promise<void> {
  const ids = Array.from(new Set(commentIds));

  if (ids.length === 0) return;

  const { data, error: authError } =
    await supabase.auth.getUser();

  if (authError) throw authError;

  const userId = data.user?.id;

  if (!userId) return;

  let updated = false;

  try {
    for (let index = 0; index < ids.length; index += 50) {
      const batch = ids.slice(index, index + 50);

      const { error } = await supabase
        .from('notifications')
        .update({
          read_at: new Date().toISOString(),
        })
        .eq('recipient_id', userId)
        .eq('type', 'comment_reply')
        .eq('target_type', 'comment')
        .in('target_id', batch)
        .is('read_at', null);

      if (error) throw error;

      updated = true;
    }
  } finally {
    if (updated) {
      notifyNotificationBadgeChanges();
    }
  }
}