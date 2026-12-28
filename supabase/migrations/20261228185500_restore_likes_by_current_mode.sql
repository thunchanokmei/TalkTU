-- Requirement change: the Like screen shows likes for the mode
-- the viewer is using now, and hides likers who changed mode.
--
-- Restores get_incoming_likes and submit_swipe to their definitions
-- before 20261228163000_show_likes_after_mode_change.sql,
-- then removes the helper function added there.
-- No table data is changed.

CREATE OR REPLACE FUNCTION public.get_incoming_likes(p_mode app_mode, p_limit integer DEFAULT 20, p_offset integer DEFAULT 0)
 RETURNS TABLE(user_id uuid, display_name text, age integer, tu_generation smallint, bio text, height_cm smallint, gender_identity gender_identity_type, faculty text, department text, photos jsonb, interests jsonb, locations jsonb)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'public'
AS $function$
begin

  if auth.uid() is null then
    raise exception 'Not authenticated';
  end if;

  if p_limit < 1 or p_limit > 50 then
    raise exception 'Invalid limit';
  end if;

  if p_offset < 0 then
    raise exception 'Invalid offset';
  end if;

  return query

  select
    p.id as user_id,

    p.display_name,

    extract(
      year from age(
        (
          now()
          at time zone 'Asia/Bangkok'
        )::date,
        up.birth_date
      )
    )::integer as age,

    p.tu_generation,

    p.bio,

    p.height_cm,

    p.gender_identity,

    sa.faculty,

    sa.department,

    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', pp.id,
            'storage_path', pp.storage_path,
            'position', pp.position
          )
          order by pp.position
        )
        from public.profile_photos pp
        where pp.user_id = p.id
      ),
      '[]'::jsonb
    ) as photos,

    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', i.id,
            'name', i.name
          )
          order by i.name
        )
        from public.user_interests ui
        join public.interests i
          on i.id = ui.interest_id
        where ui.user_id = p.id
          and i.is_active = true
      ),
      '[]'::jsonb
    ) as interests,

    coalesce(
      (
        select jsonb_agg(
          jsonb_build_object(
            'id', cl.id,
            'name', cl.name
          )
          order by cl.name
        )
        from public.user_locations ul
        join public.campus_locations cl
          on cl.id = ul.location_id
        where ul.user_id = p.id
          and cl.is_active = true
      ),
      '[]'::jsonb
    ) as locations

  from public.swipes incoming

  join public.profiles p
    on p.id = incoming.swiper_id

  join public.student_accounts sa
    on sa.user_id = p.id
    and sa.is_current_student = true

  join public.user_private up
    on up.user_id = p.id

  where
    incoming.target_id = auth.uid()

    and incoming.mode = p_mode

    and incoming.action = 'like'

    and p.onboarding_completed = true

    and p.mode = p_mode

    -- Only show likes that the current user has not answered yet.
    and not exists (
      select 1
      from public.swipes response
      where response.swiper_id = auth.uid()
        and response.target_id = p.id
        and response.mode = p_mode
    )

    -- Do not expose blocked users.
    and not exists (
      select 1
      from public.blocks b
      where
        (
          b.blocker_id = auth.uid()
          and b.blocked_id = p.id
        )
        or
        (
          b.blocker_id = p.id
          and b.blocked_id = auth.uid()
        )
    )

    -- Date mode follows the same compatibility rules as Discovery.
    and (
      p_mode = 'friends'
      or public.are_date_preferences_compatible(
        auth.uid(),
        p.id
      )
    )

  order by incoming.updated_at desc, incoming.id desc

  limit p_limit
  offset p_offset;

end;
$function$;

CREATE OR REPLACE FUNCTION public.submit_swipe(p_target_id uuid, p_mode app_mode, p_action swipe_action_type)
 RETURNS TABLE(swipe_id uuid, matched boolean, match_id uuid)
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO ''
AS $function$
declare
  v_user_id uuid;
  v_swipe_id uuid;
  v_match_id uuid;
  v_existing_match_id uuid;
  v_opposite_like_exists boolean;
  v_pair_lock bigint;
begin
  v_user_id := auth.uid();

  if v_user_id is null then
    raise exception 'Not authenticated';
  end if;

  if p_target_id is null or p_target_id = v_user_id then
    raise exception 'Cannot swipe yourself';
  end if;

  -- Lock the user pair to prevent concurrent duplicate matches.
  v_pair_lock := hashtextextended(
    least(v_user_id, p_target_id)::text
      || ':' ||
    greatest(v_user_id, p_target_id)::text,
    0
  );

  perform pg_advisory_xact_lock(v_pair_lock);

  if not exists (
    select 1
    from public.profiles p
    where p.id = p_target_id
      and p.onboarding_completed = true
      and p.mode = p_mode
  ) then
    raise exception 'Target profile is not available';
  end if;

  if exists (
    select 1
    from public.blocks b
    where
      (b.blocker_id = v_user_id and b.blocked_id = p_target_id)
      or
      (b.blocker_id = p_target_id and b.blocked_id = v_user_id)
  ) then
    raise exception 'Cannot swipe blocked user';
  end if;

  if p_mode = 'date' then
    if not public.are_date_preferences_compatible(
      v_user_id,
      p_target_id
    ) then
      raise exception 'Users are not compatible for date mode';
    end if;
  end if;

  insert into public.swipes (
    swiper_id, target_id, mode, action
  )
  values (
    v_user_id, p_target_id, p_mode, p_action
  )
  on conflict (swiper_id, target_id, mode)
  do update set
    action = excluded.action,
    updated_at = now()
  returning id into v_swipe_id;

  if p_action = 'pass' then
    return query select v_swipe_id, false, null::uuid;
    return;
  end if;

  select exists (
    select 1
    from public.swipes s
    where s.swiper_id = p_target_id
      and s.target_id = v_user_id
      and s.mode = p_mode
      and s.action = 'like'
  ) into v_opposite_like_exists;

  if not v_opposite_like_exists then
    return query select v_swipe_id, false, null::uuid;
    return;
  end if;

  -- Reuse the active room regardless of Date/Friends mode.
  select m.id
  into v_existing_match_id
  from public.matches m
  where
    least(m.user_1, m.user_2) = least(v_user_id, p_target_id)
    and greatest(m.user_1, m.user_2) = greatest(v_user_id, p_target_id)
    and m.unmatched_at is null
  order by m.matched_at asc, m.id asc
  limit 1;

  if v_existing_match_id is not null then
    return query select v_swipe_id, true, v_existing_match_id;
    return;
  end if;

  insert into public.matches (user_1, user_2, mode)
  values (
    least(v_user_id, p_target_id),
    greatest(v_user_id, p_target_id),
    p_mode
  )
  returning id into v_match_id;

  return query select v_swipe_id, true, v_match_id;
end;
$function$;

drop function if exists public.date_preferences_match_any_mode(uuid, uuid);
