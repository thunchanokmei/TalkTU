-- ขั้นที่ 1: เตรียมระบบโพสต์อายุ 7 วัน
-- ไฟล์นี้ไม่ลบอะไร และยังไม่มีโพสต์ใดถูกซ่อนหลังรัน
-- โพสต์ของแต่ละคนเริ่มนับเมื่อเจ้าของกดรับทราบ popup ในแอปใหม่
--   โพสต์เดิม: 7 วันนับจากเวลาที่กดรับทราบ
--   โพสต์ใหม่หลังกดรับทราบ: 7 วันนับจากเวลาที่โพสต์

begin;

create schema if not exists post_cleanup;
revoke all on schema post_cleanup from public, anon, authenticated;

create table if not exists post_cleanup.notice_acks (
  user_id uuid primary key references auth.users (id) on delete cascade,
  acknowledged_at timestamptz not null default now()
);
alter table post_cleanup.notice_acks enable row level security;
revoke all on table post_cleanup.notice_acks from public, anon, authenticated;


-- เจ้าของยังไม่กดรับทราบ = โพสต์ยังไม่หมดอายุ
create or replace function post_cleanup.is_expired(
  p_author_id uuid,
  p_created_at timestamptz
)
returns boolean
language sql
stable
set search_path to ''
as $function$
  select exists (
    select 1
    from post_cleanup.notice_acks a
    where a.user_id = p_author_id
      and greatest(p_created_at, a.acknowledged_at)
        <= now() - interval '7 days'
  );
$function$;


-- แอปใช้ถามว่าผู้ใช้คนนี้กดรับทราบแล้วหรือยัง
create or replace function public.has_acknowledged_post_expiry()
returns boolean
language plpgsql
stable
security definer
set search_path to ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  return exists (
    select 1
    from post_cleanup.notice_acks a
    where a.user_id = auth.uid()
  );
end;
$function$;


-- แอปเรียกเมื่อผู้ใช้กดรับทราบ กดซ้ำไม่ทำให้เวลาเลื่อน
create or replace function public.acknowledge_post_expiry()
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  insert into post_cleanup.notice_acks (user_id)
  values (auth.uid())
  on conflict (user_id) do nothing;
end;
$function$;

revoke all on function public.has_acknowledged_post_expiry() from public, anon;
revoke all on function public.acknowledge_post_expiry() from public, anon;
grant execute on function public.has_acknowledged_post_expiry() to authenticated;
grant execute on function public.acknowledge_post_expiry() to authenticated;


-- กันไม่ให้ผู้ใช้เปลี่ยนเวลาโพสต์เองเพื่อยืดอายุ
create or replace function public.protect_post_created_at()
returns trigger
language plpgsql
set search_path to ''
as $function$
begin
  if current_user in ('anon', 'authenticated') then
    if tg_op = 'INSERT' then
      new.created_at := now();
    else
      new.created_at := old.created_at;
    end if;
  end if;

  return new;
end;
$function$;

drop trigger if exists protect_post_created_at on public.posts;

create trigger protect_post_created_at
  before insert or update on public.posts
  for each row execute function public.protect_post_created_at();


-- โพสต์ที่หมดอายุแล้ว รับไลก์ คอมเมนต์ หรือ reply เพิ่มไม่ได้
create or replace function public.reject_expired_post_activity()
returns trigger
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if exists (
    select 1
    from public.posts p
    where p.id = new.post_id
      and post_cleanup.is_expired(p.author_id, p.created_at)
  ) then
    raise exception 'Post unavailable';
  end if;

  return new;
end;
$function$;

revoke all on function public.reject_expired_post_activity()
  from public, anon, authenticated;

drop trigger if exists reject_expired_post_comment on public.comments;

create trigger reject_expired_post_comment
  before insert on public.comments
  for each row execute function public.reject_expired_post_activity();

drop trigger if exists reject_expired_post_like on public.post_likes;

create trigger reject_expired_post_like
  before insert on public.post_likes
  for each row execute function public.reject_expired_post_activity();


-- ฟังก์ชันเดิมจาก Supabase จริง เพิ่มแค่เงื่อนไขวันหมดอายุ
CREATE OR REPLACE FUNCTION public.get_feed_posts(p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(post_id uuid, content text, created_at timestamp with time zone, images jsonb, like_count bigint, comment_count bigint, liked_by_me boolean, is_mine boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin

  if auth.uid() is null then
    raise exception
      'Not authenticated';
  end if;

  if p_limit < 1
     or p_limit > 50 then
    raise exception
      'Invalid limit';
  end if;

  if p_offset < 0 then
    raise exception
      'Invalid offset';
  end if;

  return query

  select
    p.id as post_id,

    p.content,

    p.created_at,

    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id',
              pi.id,

            'storage_path',
              pi.storage_path,

            'position',
              pi.position
          )
          order by pi.position
        )

        from public.post_images pi

        where
          pi.post_id = p.id
      ),
      '[]'::jsonb
    ) as images,

    (
      select count(*)
      from public.post_likes pl
      where
        pl.post_id = p.id
    ) as like_count,

    (
      select count(*)
      from public.comments c
      where
        c.post_id = p.id
        and c.deleted_at is null
    ) as comment_count,

    exists (
      select 1
      from public.post_likes my_like
      where
        my_like.post_id = p.id
        and
        my_like.user_id =
          auth.uid()
    ) as liked_by_me,

    (
      p.author_id =
      auth.uid()
    ) as is_mine

  from public.posts p

  where
    p.deleted_at is null

    -- Hide posts older than their 7-day lifetime.
    and not post_cleanup.is_expired(p.author_id, p.created_at)

    -- Do not show posts when either user
    -- has blocked the other.
    and not exists (
      select 1
      from public.blocks b
      where
        (
          b.blocker_id =
            auth.uid()

          and b.blocked_id =
            p.author_id
        )

        or

        (
          b.blocker_id =
            p.author_id

          and b.blocked_id =
            auth.uid()
        )
    )

  order by
    p.created_at desc,
    p.id desc

  limit p_limit
  offset p_offset;

end;
$function$;


CREATE OR REPLACE FUNCTION public.get_post_comments(p_post_id uuid, p_limit integer DEFAULT 50, p_offset integer DEFAULT 0)
 RETURNS TABLE(comment_id uuid, parent_comment_id uuid, content text, created_at timestamp with time zone, is_mine boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
BEGIN
  IF auth.uid() IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  IF NOT EXISTS (
    SELECT 1
    FROM public.posts p
    WHERE p.id = p_post_id
      AND p.deleted_at IS NULL
      AND NOT post_cleanup.is_expired(p.author_id, p.created_at)
      AND NOT EXISTS (
        SELECT 1
        FROM public.blocks b
        WHERE
          (b.blocker_id = auth.uid()
           AND b.blocked_id = p.author_id)
          OR
          (b.blocker_id = p.author_id
           AND b.blocked_id = auth.uid())
      )
  ) THEN
    RAISE EXCEPTION 'Post unavailable';
  END IF;

  RETURN QUERY
  SELECT
    c.id,
    c.parent_comment_id,
    c.content,
    c.created_at,
    (c.author_id = auth.uid())
  FROM public.comments c
  WHERE c.post_id = p_post_id
    AND c.deleted_at IS NULL
    AND NOT EXISTS (
      SELECT 1
      FROM public.blocks b
      WHERE
        (b.blocker_id = auth.uid()
         AND b.blocked_id = c.author_id)
        OR
        (b.blocker_id = c.author_id
         AND b.blocked_id = auth.uid())
    )
  ORDER BY c.created_at ASC, c.id ASC
  LIMIT LEAST(GREATEST(COALESCE(p_limit, 50), 1), 500)
  OFFSET GREATEST(COALESCE(p_offset, 0), 0);
END;
$function$;

-- ฟังก์ชันเปิดโพสต์จากแจ้งเตือนและ My post จาก Supabase จริง
-- เพิ่มแค่เงื่อนไขวันหมดอายุ
CREATE OR REPLACE FUNCTION feed_navigation_internal.get_post_by_id(p_post_id uuid)
 RETURNS TABLE(post_id uuid, content text, created_at timestamp with time zone, images jsonb, like_count bigint, comment_count bigint, liked_by_me boolean, is_mine boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid := auth.uid();
BEGIN

  -- Authentication

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;

  RETURN QUERY

  SELECT
    p.id,
    p.content,
    p.created_at,

    -- รูปภาพของโพสต์

    COALESCE(
      (
        SELECT jsonb_agg(
          jsonb_build_object(
            'id', pi.id,
            'storage_path', pi.storage_path,
            'position', pi.position
          )
          ORDER BY pi.position
        )
        FROM public.post_images pi
        WHERE pi.post_id = p.id
      ),
      '[]'::jsonb
    ),

    -- จำนวน Like

    (
      SELECT count(*)
      FROM public.post_likes pl
      WHERE pl.post_id = p.id
    ),

    -- จำนวน Comment

    (
      SELECT count(*)
      FROM public.comments c
      WHERE c.post_id = p.id
        AND c.deleted_at IS NULL
    ),

    -- ผู้ใช้ปัจจุบันกด Like หรือยัง

    EXISTS (
      SELECT 1
      FROM public.post_likes ml
      WHERE ml.post_id = p.id
        AND ml.user_id = v_user_id
    ),

    -- เป็นโพสต์ของตัวเองหรือไม่

    (p.author_id = v_user_id)

  FROM public.posts p

  WHERE p.id = p_post_id

    -- ไม่เปิดโพสต์ที่ถูกลบ

    AND p.deleted_at IS NULL

    -- ไม่เปิดโพสต์ที่หมดอายุ
    AND NOT post_cleanup.is_expired(p.author_id, p.created_at)

    -- ตรวจ Block ทั้งสองทิศทาง

    AND NOT EXISTS (
      SELECT 1
      FROM public.blocks b
      WHERE
        (
          b.blocker_id = v_user_id
          AND b.blocked_id = p.author_id
        )
        OR
        (
          b.blocker_id = p.author_id
          AND b.blocked_id = v_user_id
        )
    );

END;
$function$;


CREATE OR REPLACE FUNCTION feed_navigation_internal.get_my_posts(p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(post_id uuid, content text, created_at timestamp with time zone, images jsonb, like_count bigint, comment_count bigint, liked_by_me boolean, is_mine boolean)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$

DECLARE

  v_user_id uuid := auth.uid();

BEGIN

  -- Authentication validation

  IF v_user_id IS NULL THEN

    RAISE EXCEPTION 'Not authenticated';

  END IF;


  -- Limit validation

  IF p_limit IS NULL
    OR p_limit < 1
    OR p_limit > 50
  THEN

    RAISE EXCEPTION 'Invalid limit';

  END IF;


  -- Offset validation

  IF p_offset IS NULL
    OR p_offset < 0
  THEN

    RAISE EXCEPTION 'Invalid offset';

  END IF;


  -- Select active posts owned by the current user

  RETURN QUERY

  WITH selected_posts AS MATERIALIZED (

    SELECT
      p.id,
      p.created_at

    FROM public.posts p

    WHERE p.author_id = v_user_id

      AND p.deleted_at IS NULL

      -- ไม่แสดงโพสต์ที่หมดอายุ
      AND NOT post_cleanup.is_expired(p.author_id, p.created_at)

    ORDER BY
      p.created_at DESC,
      p.id DESC

    LIMIT p_limit
    OFFSET p_offset

  )

  SELECT

    detail.post_id,
    detail.content,
    detail.created_at,
    detail.images,
    detail.like_count,
    detail.comment_count,
    detail.liked_by_me,
    detail.is_mine

  FROM selected_posts sp

  CROSS JOIN LATERAL

    feed_navigation_internal.get_post_by_id(
      sp.id
    ) AS detail

  ORDER BY

    sp.created_at DESC,
    sp.id DESC;

END;

$function$;


CREATE OR REPLACE FUNCTION feed_navigation_internal.get_notification_post_target(p_notification_id uuid)
 RETURNS TABLE(post_id uuid, comment_id uuid)
 LANGUAGE plpgsql
 STABLE SECURITY DEFINER
 SET search_path TO ''
AS $function$
DECLARE
  v_user_id uuid := auth.uid();

  v_notification public.notifications%ROWTYPE;

  v_post_id uuid;
  v_comment_id uuid;
  v_target_id uuid;

  v_actor_id uuid;
  v_post_owner uuid;

  v_parent_id uuid;
  v_parent_owner uuid;

  v_key_id text;

  v_uuid_pattern CONSTANT text :=
    '^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$';

BEGIN

  -- 1. Authentication

  IF v_user_id IS NULL THEN
    RAISE EXCEPTION 'Not authenticated';
  END IF;


  -- 2. อ่านเฉพาะ Notification ของตัวเอง

  SELECT n.*
  INTO v_notification
  FROM public.notifications n
  WHERE n.id = p_notification_id
    AND n.recipient_id = v_user_id;

  IF NOT FOUND THEN
    RETURN;
  END IF;


  -- 3. อนุญาตเฉพาะ Feed Notification

  IF v_notification.type NOT IN (
    'post_like',
    'post_comment',
    'comment_reply'
  ) THEN
    RETURN;
  END IF;


  -- 4. ตรวจ target_id ก่อนแปลง text เป็น UUID

  IF v_notification.target_id IS NULL
    OR v_notification.target_id !~ v_uuid_pattern
  THEN
    RETURN;
  END IF;

  v_target_id := v_notification.target_id::uuid;


  -- 5. Post Like

  IF v_notification.type = 'post_like' THEN

    IF v_notification.target_type
      IS DISTINCT FROM 'post'
    THEN
      RETURN;
    END IF;

    v_post_id := v_target_id;

    -- event_key = post_like:POST_ID:ACTOR_ID

    v_key_id := split_part(
      v_notification.event_key, ':', 3
    );

    IF v_key_id IS NULL
      OR v_key_id !~ v_uuid_pattern
    THEN
      RETURN;
    END IF;

    v_actor_id := v_key_id::uuid;

    IF v_notification.event_key IS DISTINCT FROM
      (
        'post_like:' || v_post_id::text
        || ':' || v_actor_id::text
      )
    THEN
      RETURN;
    END IF;

    -- ตรวจว่ามี Like อยู่จริง

    IF NOT EXISTS (
      SELECT 1
      FROM public.post_likes pl
      WHERE pl.post_id = v_post_id
        AND pl.user_id = v_actor_id
    ) THEN
      RETURN;
    END IF;


  -- 6. Post Comment / Comment Reply

  ELSE

    -- event_key = TYPE:COMMENT_ID:RECIPIENT_ID

    v_key_id := split_part(
      v_notification.event_key, ':', 2
    );

    IF v_key_id IS NULL
      OR v_key_id !~ v_uuid_pattern
    THEN
      RETURN;
    END IF;

    v_comment_id := v_key_id::uuid;

    IF v_notification.event_key IS DISTINCT FROM
      (
        v_notification.type
        || ':' || v_comment_id::text
        || ':' || v_user_id::text
      )
    THEN
      RETURN;
    END IF;

    -- ค้นหาคอมเมนต์ต้นทาง

    SELECT
      c.post_id,
      c.author_id,
      c.parent_comment_id
    INTO
      v_post_id,
      v_actor_id,
      v_parent_id
    FROM public.comments c
    WHERE c.id = v_comment_id
      AND c.deleted_at IS NULL;

    IF NOT FOUND THEN
      RETURN;
    END IF;


    -- 6A. Post Comment

    IF v_notification.type = 'post_comment' THEN

      IF v_notification.target_type
        IS DISTINCT FROM 'post'
        OR v_target_id <> v_post_id
        OR v_parent_id IS NOT NULL
      THEN
        RETURN;
      END IF;


    -- 6B. Comment Reply

    ELSE

      IF v_notification.target_type
        IS DISTINCT FROM 'comment'
        OR v_target_id <> v_comment_id
        OR v_parent_id IS NULL
      THEN
        RETURN;
      END IF;

      -- ตรวจ Parent Comment

      SELECT c.author_id
      INTO v_parent_owner
      FROM public.comments c
      WHERE c.id = v_parent_id
        AND c.post_id = v_post_id
        AND c.deleted_at IS NULL;

      IF NOT FOUND THEN
        RETURN;
      END IF;

      -- Parent Comment ต้องเป็นของผู้รับ Notification

      IF v_parent_owner IS DISTINCT FROM v_user_id THEN
        RETURN;
      END IF;

    END IF;

  END IF;


  -- 7. ตรวจว่าโพสต์ยังมีอยู่และยังไม่หมดอายุ

  SELECT p.author_id
  INTO v_post_owner
  FROM public.posts p
  WHERE p.id = v_post_id
    AND p.deleted_at IS NULL
    AND NOT post_cleanup.is_expired(p.author_id, p.created_at);

  IF NOT FOUND THEN
    RETURN;
  END IF;


  -- 8. Post Like / Post Comment
  -- ผู้รับต้องเป็นเจ้าของโพสต์จริง

  IF v_notification.type IN (
    'post_like',
    'post_comment'
  )
  AND v_post_owner IS DISTINCT FROM v_user_id
  THEN
    RETURN;
  END IF;


  -- 9. ไม่อนุญาต Self Notification

  IF v_actor_id IS NULL
    OR v_actor_id = v_user_id
  THEN
    RETURN;
  END IF;


  -- 10. ตรวจ Block ทั้งสองทิศทาง
  -- ระหว่างผู้รับกับเจ้าของโพสต์
  -- และระหว่างผู้รับกับผู้ก่อให้เกิด Notification

  IF EXISTS (
    SELECT 1
    FROM public.blocks b
    WHERE
      (
        b.blocker_id = v_user_id
        AND b.blocked_id IN (
          v_post_owner,
          v_actor_id
        )
      )
      OR
      (
        b.blocked_id = v_user_id
        AND b.blocker_id IN (
          v_post_owner,
          v_actor_id
        )
      )
  ) THEN
    RETURN;
  END IF;


  -- 11. ส่งกลับเฉพาะ ID ที่จำเป็น
  -- ไม่คืน author_id หรือ event_key

  RETURN QUERY
  SELECT
    v_post_id,
    v_comment_id;

END;
$function$;

commit;

-- ผลที่ควรได้: ready = true, acknowledged_users = 0, hidden_posts = 0
select
  true as ready,
  (select count(*) from post_cleanup.notice_acks) as acknowledged_users,
  (select count(*) from public.posts p
   where post_cleanup.is_expired(p.author_id, p.created_at)) as hidden_posts;
