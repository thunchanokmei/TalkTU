import { createClient } from 'npm:@supabase/supabase-js@2';

const BUCKET = 'post-images';
const MAX_BATCHES = 10;

function getAdminKey(): string {
  const keys = Deno.env.get('SUPABASE_SECRET_KEYS');
  const key = keys ? JSON.parse(keys).default : undefined;
  const adminKey = key ?? Deno.env.get('SUPABASE_SERVICE_ROLE_KEY');

  if (!adminKey) {
    throw new Error('Missing Supabase admin key.');
  }

  return adminKey;
}

Deno.serve(async (request) => {
  const token = request.headers.get('x-cleanup-token');

  if (!token) {
    return Response.json({ ok: false }, { status: 401 });
  }

  try {
    const supabase = createClient(
      Deno.env.get('SUPABASE_URL')!,
      getAdminKey(),
      { auth: { persistSession: false, autoRefreshToken: false } }
    );

    let removed = 0;

    for (let batch = 0; batch < MAX_BATCHES; batch++) {
      const { data, error } = await supabase.rpc(
        'claim_expired_post_images',
        { p_token: token }
      );

      if (error) throw error;

      const images = (data ?? []) as { id: number; storage_path: string }[];

      if (images.length === 0) break;

      const { error: removeError } = await supabase.storage
        .from(BUCKET)
        .remove(images.map((image) => image.storage_path));

      // Keep the queue rows on failure so the next run retries them.
      if (removeError) throw removeError;

      const { error: finishError } = await supabase.rpc(
        'finish_expired_post_images',
        { p_token: token, p_ids: images.map((image) => image.id) }
      );

      if (finishError) throw finishError;

      removed += images.length;
    }

    return Response.json({ ok: true, removed });
  } catch (error) {
    console.error('purge-post-images error:', error);
    return Response.json({ ok: false }, { status: 500 });
  }
});
