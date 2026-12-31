-- Let signed-in users delete comments and replies.
-- The existing RLS policy "users delete own comments" still limits
-- deletion to rows where author_id = auth.uid().
grant delete on table public.comments to authenticated;
