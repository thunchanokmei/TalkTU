import { supabase } from '../../../lib/supabase';

/** True when the signed-in user has accepted the 7-day post notice. */
export async function hasAcknowledgedPostExpiry(): Promise<boolean> {
  const { data, error } = await supabase.rpc('has_acknowledged_post_expiry');

  if (error) {
    throw error;
  }

  return data === true;
}

/** Starts the 7-day lifetime for the signed-in user's posts. */
export async function acknowledgePostExpiry(): Promise<void> {
  const { error } = await supabase.rpc('acknowledge_post_expiry');

  if (error) {
    throw error;
  }
}
