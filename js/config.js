import { createClient } from '@supabase/supabase-js';

export const APP_NAME = 'Mappageddon 2.0';
export const SITE_URL = 'https://jgforge.github.io/Mappageddon-2.0/';
export const SUPABASE_URL = 'https://btqhddmknmpbvmhtxvgr.supabase.co';
export const SUPABASE_PUBLISHABLE_KEY = 'sb_publishable_BgkpeXFv7I2dfgxeyRekSA_CIWF6Opb';
export const STORAGE_BUCKET = 'vtt-assets';

export const ICE_SERVERS = [
  { urls: 'stun:stun.l.google.com:19302' },
  { urls: 'stun:stun1.l.google.com:19302' }
];

export const supabase = createClient(SUPABASE_URL, SUPABASE_PUBLISHABLE_KEY, {
  auth: {
    persistSession: true,
    autoRefreshToken: true,
    detectSessionInUrl: true
  },
  realtime: {
    params: {
      eventsPerSecond: 20
    }
  }
});
