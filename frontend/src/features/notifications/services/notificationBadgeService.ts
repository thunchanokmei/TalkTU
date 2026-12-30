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
  const { data, error: authError } = await supabase.auth.getUser();
  if (authError) throw authError;

  const userId = data.user?.id;
  if (!userId) return { like: false, feed: false, myPosts: false };

  const [matches, posts, replies] = await Promise.all([
    supabase.from('notifications')
      .select('id', { head: true, count: 'exact' })
      .eq('recipient_id', userId)
      .eq('type', 'new_match')
      .is('read_at', null),
    supabase.from('notifications')
      .select('id', { head: true, count: 'exact' })
      .eq('recipient_id', userId)
      .in('type', ['post_like', 'post_comment'])
      .is('read_at', null),
    supabase.from('notifications')
      .select('id', { head: true, count: 'exact' })
      .eq('recipient_id', userId)
      .eq('type', 'comment_reply')
      .is('read_at', null),
  ]);

  if (matches.error) throw matches.error;
  if (posts.error) throw posts.error;
  if (replies.error) throw replies.error;

  const myPosts = (posts.count ?? 0) > 0;
  return {
    like: (matches.count ?? 0) > 0,
    feed: myPosts || (replies.count ?? 0) > 0,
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
  const { data, error: authError } =
    await supabase.auth.getUser();

  if (authError) throw authError;

  const userId = data.user?.id;

  if (!userId) return [];

  const postIds = new Set<string>();

  const pageSize = 200;

  let lastId: string | null = null;

  while (true) {
    let query = supabase
      .from('notifications')
      .select('id, target_id')
      .eq('recipient_id', userId)
      .eq('target_type', 'post')
      .in('type', ['post_like', 'post_comment'])
      .is('read_at', null)
      .order('id', { ascending: true })
      .limit(pageSize);

    if (lastId !== null) {
      query = query.gt('id', lastId);
    }

    const {
      data: rows,
      error,
    } = await query;

    if (error) throw error;

    if (!rows || rows.length === 0) {
      break;
    }

    for (const row of rows) {
      if (row.target_id) {
        postIds.add(row.target_id);
      }
    }

    if (rows.length < pageSize) {
      break;
    }

    lastId = rows[rows.length - 1].id;
  }

  return Array.from(postIds);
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

