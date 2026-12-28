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
