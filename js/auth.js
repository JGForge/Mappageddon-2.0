import { supabase, SITE_URL } from './config.js';

/**
 * Initiates Discord OAuth sign-in redirecting back to GitHub Pages root.
 */
export async function signInWithDiscord() {
  const { error } = await supabase.auth.signInWithOAuth({
    provider: 'discord',
    options: {
      redirectTo: SITE_URL,
      scopes: 'identify'
    }
  });
  if (error) {
    throw error;
  }
}

/**
 * Signs out the current user.
 */
export async function signOutUser() {
  const { error } = await supabase.auth.signOut();
  if (error) {
    throw error;
  }
}

/**
 * Restores active session on initial load.
 */
export async function restoreSession() {
  const { data, error } = await supabase.auth.getSession();
  if (error) {
    console.error('Session restore error:', error);
    return null;
  }
  return data?.session ?? null;
}

/**
 * Extracts Discord metadata from auth user and upserts into public.profiles.
 */
export async function syncDiscordProfile(user) {
  if (!user) return null;

  const meta = user.user_metadata || {};
  const customClaims = meta.custom_claims || {};

  const discordId = String(meta.provider_id || meta.sub || user.id);
  const username =
    customClaims.global_name ||
    meta.name ||
    meta.preferred_username ||
    'Adventurer';
  const globalName =
    meta.full_name ||
    customClaims.global_name ||
    username;
  const avatarUrl =
    meta.avatar_url ||
    meta.picture ||
    `https://cdn.discordapp.com/embed/avatars/${Number(BigInt(discordId.replace(/\D/g, '0') || '0') % 5n)}.png`;

  const profilePayload = {
    id: user.id,
    discord_id: discordId,
    username,
    global_name: globalName,
    avatar_url: avatarUrl,
    updated_at: new Date().toISOString()
  };

  const { data, error } = await supabase
    .from('profiles')
    .upsert(profilePayload, { onConflict: 'id' })
    .select()
    .single();

  if (error) {
    console.warn('Profile upsert fallback:', error.message);
    return profilePayload;
  }

  return data;
}
