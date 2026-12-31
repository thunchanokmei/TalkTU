-- ขั้นที่ 2: ลบโพสต์ถาวรเป็นรอบๆ  *** ลบแล้วกู้คืนไม่ได้ ***
-- ต้องรันขั้นที่ 1 และ deploy Edge Function purge-post-images ก่อน
--
-- ระบบจะลบ (ทุกชั่วโมง นาทีที่ 5)
--   โพสต์ที่ครบ 7 วันหลังเจ้าของกดรับทราบ
--   โพสต์ที่เจ้าของกดลบเองมาแล้วเกิน 7 วัน
-- ระบบจะไม่ลบ
--   โพสต์ที่ถูก report หรือมีคอมเมนต์ที่ถูก report

begin;

-- แก้แค่บรรทัดนี้: ใส่ Project URL ของคุณ (ไม่ใช่รหัสลับ)
set local post_cleanup.project_url = 'https://YOUR-PROJECT-REF.supabase.co';

do $do$
begin
  if current_setting('post_cleanup.project_url')
    !~ '^https://[a-z0-9]{20}\.supabase\.co$' then
    raise exception 'ยังไม่ได้ใส่ Project URL หรือรูปแบบไม่ถูกต้อง (ห้ามมี / ปิดท้าย)';
  end if;
end;
$do$;

create extension if not exists pg_net;

create schema if not exists post_cleanup;
revoke all on schema post_cleanup from public, anon, authenticated;

-- คิวไฟล์รูปที่รอลบ เก็บไว้จนกว่า Storage จะลบสำเร็จ
create table if not exists post_cleanup.image_queue (
  id bigint generated always as identity primary key,
  storage_path text not null unique,
  queued_at timestamptz not null default now(),
  attempts integer not null default 0
);
alter table post_cleanup.image_queue enable row level security;
revoke all on table post_cleanup.image_queue from public, anon, authenticated;

create table if not exists post_cleanup.config (
  id boolean primary key default true check (id),
  project_url text not null
);
alter table post_cleanup.config enable row level security;
revoke all on table post_cleanup.config from public, anon, authenticated;

insert into post_cleanup.config (project_url)
values (current_setting('post_cleanup.project_url'))
on conflict (id) do update set project_url = excluded.project_url;

-- โพสต์ที่ถึงเวลาลบถาวร
create or replace view post_cleanup.purgeable_posts as
  select p.id, p.created_at
  from public.posts p
  where (
      post_cleanup.is_expired(p.author_id, p.created_at)
      or p.deleted_at <= now() - interval '7 days'
    )
    -- โพสต์ที่ถูก report เก็บไว้ให้ทีมตรวจ
    and not exists (
      select 1
      from public.reports r
      where r.target_type::text = 'post'
        and r.target_id::text = p.id::text
    )
    -- โพสต์ที่มีคอมเมนต์ถูก report ก็เก็บไว้ เพราะคอมเมนต์จะหายไปพร้อมโพสต์
    and not exists (
      select 1
      from public.reports r
      join public.comments c on c.id = r.target_id
      where r.target_type::text = 'comment'
        and c.post_id = p.id
    );
revoke all on post_cleanup.purgeable_posts from public, anon, authenticated;

create or replace function post_cleanup.purge_expired_posts(p_limit integer default 500)
returns integer
language plpgsql
security definer
set search_path to ''
as $function$
declare
  v_ids uuid[];
  v_count integer;
begin
  select array_agg(t.id) into v_ids
  from (
    select p.id
    from public.posts p
    where p.id in (select pp.id from post_cleanup.purgeable_posts pp)
    order by p.created_at
    limit p_limit
    for update skip locked
  ) t;

  if v_ids is null then
    return 0;
  end if;

  -- รับเฉพาะรูปในโฟลเดอร์ของโพสต์นั้นเอง
  insert into post_cleanup.image_queue (storage_path)
  select pi.storage_path
  from public.post_images pi
  where pi.post_id = any (v_ids)
    and starts_with(pi.storage_path, pi.post_id::text || '/')
    and position('..' in pi.storage_path) = 0
  on conflict (storage_path) do nothing;

  -- รูป คอมเมนต์ reply และไลก์หายตามด้วย on delete cascade
  delete from public.posts p where p.id = any (v_ids);
  get diagnostics v_count = row_count;
  return v_count;
end;
$function$;
revoke all on function post_cleanup.purge_expired_posts(integer) from public, anon, authenticated;

-- รหัสสุ่มระหว่าง cron กับ Edge Function
do $do$
begin
  if not exists (select 1 from vault.secrets where name = 'post_cleanup_token') then
    perform vault.create_secret(
      replace(gen_random_uuid()::text || gen_random_uuid()::text, '-', ''),
      'post_cleanup_token');
  end if;
end;
$do$;

create or replace function public.claim_expired_post_images(p_token text)
returns table(id bigint, storage_path text)
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if not exists (
    select 1 from vault.decrypted_secrets s
    where s.name = 'post_cleanup_token' and s.decrypted_secret = p_token
  ) then
    raise exception 'Invalid cleanup token';
  end if;

  return query
  update post_cleanup.image_queue q
  set attempts = q.attempts + 1
  where q.id in (
    select q2.id from post_cleanup.image_queue q2
    order by q2.attempts, q2.id
    limit 100
    for update skip locked
  )
  returning q.id, q.storage_path;
end;
$function$;

create or replace function public.finish_expired_post_images(p_token text, p_ids bigint[])
returns void
language plpgsql
security definer
set search_path to ''
as $function$
begin
  if not exists (
    select 1 from vault.decrypted_secrets s
    where s.name = 'post_cleanup_token' and s.decrypted_secret = p_token
  ) then
    raise exception 'Invalid cleanup token';
  end if;

  delete from post_cleanup.image_queue q where q.id = any (p_ids);
end;
$function$;

revoke all on function public.claim_expired_post_images(text) from public, anon, authenticated;
revoke all on function public.finish_expired_post_images(text, bigint[]) from public, anon, authenticated;
grant execute on function public.claim_expired_post_images(text) to service_role;
grant execute on function public.finish_expired_post_images(text, bigint[]) to service_role;

select cron.schedule('purge-expired-posts', '5 * * * *',
  $$select post_cleanup.purge_expired_posts();$$);

select cron.schedule('purge-expired-post-images', '10 * * * *', $$
  select net.http_post(
    url := (select project_url from post_cleanup.config)
      || '/functions/v1/purge-post-images',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-cleanup-token', (select decrypted_secret from vault.decrypted_secrets where name = 'post_cleanup_token')
    ),
    body := '{}'::jsonb,
    timeout_milliseconds := 60000
  )
  where exists (select 1 from post_cleanup.image_queue);
$$);

commit;

-- จำนวนโพสต์ที่จะถูกลบถาวรในรอบแรก และเวลารอบแรก
select
  (select count(*) from post_cleanup.purgeable_posts) as posts_to_delete_first_round,
  (select count(*) from cron.job where jobname like 'purge-expired-post%') as cron_jobs,
  date_trunc('hour', now() - interval '5 minutes')
    + interval '1 hour 5 minutes' as first_round_at;
