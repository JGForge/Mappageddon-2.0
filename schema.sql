-- Mappageddon 2.0 - Complete PostgreSQL Schema for Supabase
-- Run this entire script in the Supabase SQL Editor.

-- 1. Extensions
CREATE EXTENSION IF NOT EXISTS "pgcrypto";

-- 2. Tables

-- Profiles (synced from Discord OAuth metadata)
CREATE TABLE IF NOT EXISTS public.profiles (
  id UUID PRIMARY KEY REFERENCES auth.users(id) ON DELETE CASCADE,
  discord_id TEXT UNIQUE,
  username TEXT,
  global_name TEXT,
  avatar_url TEXT,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Campaigns
CREATE TABLE IF NOT EXISTS public.campaigns (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  name TEXT NOT NULL,
  description TEXT DEFAULT '',
  invite_code TEXT NOT NULL UNIQUE,
  dm_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  active_map_id UUID,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Campaign Members
CREATE TABLE IF NOT EXISTS public.campaign_members (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  role TEXT NOT NULL CHECK (role IN ('dm', 'player')),
  joined_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, user_id)
);

-- Maps
CREATE TABLE IF NOT EXISTS public.maps (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  name TEXT NOT NULL,
  background_url TEXT DEFAULT '',
  width INTEGER NOT NULL DEFAULT 2400,
  height INTEGER NOT NULL DEFAULT 1800,
  grid_type TEXT NOT NULL DEFAULT 'square' CHECK (grid_type IN ('square', 'hex', 'none')),
  grid_size INTEGER NOT NULL DEFAULT 60,
  grid_scale_ft INTEGER NOT NULL DEFAULT 5,
  grid_color TEXT NOT NULL DEFAULT 'rgba(255, 255, 255, 0.18)',
  fog_data JSONB NOT NULL DEFAULT '{"enabled": true, "revealed": []}'::jsonb,
  map_maker_data JSONB NOT NULL DEFAULT '{"tiles": [], "walls": [], "markers": [], "bgColor": "#141820"}'::jsonb,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Add foreign key from campaigns.active_map_id -> maps.id now that maps exists
ALTER TABLE public.campaigns
  DROP CONSTRAINT IF EXISTS fk_campaigns_active_map;
ALTER TABLE public.campaigns
  ADD CONSTRAINT fk_campaigns_active_map
  FOREIGN KEY (active_map_id) REFERENCES public.maps(id) ON DELETE SET NULL;

-- Tokens
CREATE TABLE IF NOT EXISTS public.tokens (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  map_id UUID NOT NULL REFERENCES public.maps(id) ON DELETE CASCADE,
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  owner_id UUID REFERENCES public.profiles(id) ON DELETE SET NULL,
  name TEXT NOT NULL DEFAULT 'Adventurer',
  avatar_url TEXT DEFAULT '',
  color TEXT NOT NULL DEFAULT '#d97706',
  x DOUBLE PRECISION NOT NULL DEFAULT 300,
  y DOUBLE PRECISION NOT NULL DEFAULT 300,
  size_cells DOUBLE PRECISION NOT NULL DEFAULT 1,
  hp_current INTEGER NOT NULL DEFAULT 20,
  hp_max INTEGER NOT NULL DEFAULT 20,
  ac INTEGER NOT NULL DEFAULT 14,
  conditions TEXT[] NOT NULL DEFAULT ARRAY[]::TEXT[],
  is_npc BOOLEAN NOT NULL DEFAULT FALSE,
  hidden_from_players BOOLEAN NOT NULL DEFAULT FALSE,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Characters (D&D 5e JSONB sheet)
CREATE TABLE IF NOT EXISTS public.characters (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  name TEXT NOT NULL DEFAULT 'Unnamed Hero',
  sheet_data JSONB NOT NULL DEFAULT '{}'::jsonb,
  updated_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  UNIQUE (campaign_id, user_id)
);

-- Chat & Dice Roll Feed
CREATE TABLE IF NOT EXISTS public.chat_messages (
  id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id UUID NOT NULL REFERENCES public.campaigns(id) ON DELETE CASCADE,
  user_id UUID NOT NULL REFERENCES public.profiles(id) ON DELETE CASCADE,
  sender_name TEXT NOT NULL,
  sender_avatar TEXT DEFAULT '',
  message_type TEXT NOT NULL DEFAULT 'chat' CHECK (message_type IN ('chat', 'roll', 'system')),
  content TEXT NOT NULL,
  roll_data JSONB,
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

-- Indexes for query performance
CREATE INDEX IF NOT EXISTS idx_campaign_members_campaign ON public.campaign_members(campaign_id);
CREATE INDEX IF NOT EXISTS idx_campaign_members_user ON public.campaign_members(user_id);
CREATE INDEX IF NOT EXISTS idx_maps_campaign ON public.maps(campaign_id);
CREATE INDEX IF NOT EXISTS idx_tokens_map ON public.tokens(map_id);
CREATE INDEX IF NOT EXISTS idx_tokens_campaign ON public.tokens(campaign_id);
CREATE INDEX IF NOT EXISTS idx_characters_campaign ON public.characters(campaign_id);
CREATE INDEX IF NOT EXISTS idx_chat_messages_campaign_created ON public.chat_messages(campaign_id, created_at DESC);

-- 3. Auth User Trigger (Discord Metadata Extraction)
CREATE OR REPLACE FUNCTION public.handle_new_user()
RETURNS TRIGGER
LANGUAGE plpgsql
SECURITY DEFINER
SET search_path = public
AS $$
DECLARE
  v_discord_id TEXT;
  v_username TEXT;
  v_global_name TEXT;
  v_avatar_url TEXT;
BEGIN
  v_discord_id := COALESCE(
    NEW.raw_user_meta_data->>'provider_id',
    NEW.raw_user_meta_data->>'sub',
    NEW.id::TEXT
  );
  v_username := COALESCE(
    NEW.raw_user_meta_data->'custom_claims'->>'global_name',
    NEW.raw_user_meta_data->>'name',
    NEW.raw_user_meta_data->>'preferred_username',
    'Adventurer'
  );
  v_global_name := COALESCE(
    NEW.raw_user_meta_data->>'full_name',
    NEW.raw_user_meta_data->'custom_claims'->>'global_name',
    v_username
  );
  v_avatar_url := COALESCE(
    NEW.raw_user_meta_data->>'avatar_url',
    NEW.raw_user_meta_data->>'picture',
    ''
  );

  INSERT INTO public.profiles (id, discord_id, username, global_name, avatar_url, updated_at)
  VALUES (NEW.id, v_discord_id, v_username, v_global_name, v_avatar_url, NOW())
  ON CONFLICT (id) DO UPDATE SET
    discord_id = EXCLUDED.discord_id,
    username = EXCLUDED.username,
    global_name = EXCLUDED.global_name,
    avatar_url = EXCLUDED.avatar_url,
    updated_at = NOW();

  RETURN NEW;
END;
$$;

DROP TRIGGER IF EXISTS on_auth_user_created ON auth.users;
CREATE TRIGGER on_auth_user_created
  AFTER INSERT ON auth.users
  FOR EACH ROW EXECUTE FUNCTION public.handle_new_user();

-- 4. Helper Security Functions for RLS
CREATE OR REPLACE FUNCTION public.is_campaign_member(p_campaign_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.campaign_members
    WHERE campaign_id = p_campaign_id
      AND user_id = auth.uid()
  );
$$;

CREATE OR REPLACE FUNCTION public.is_campaign_dm(p_campaign_id UUID)
RETURNS BOOLEAN
LANGUAGE sql
STABLE
SECURITY DEFINER
SET search_path = public
AS $$
  SELECT EXISTS (
    SELECT 1 FROM public.campaign_members
    WHERE campaign_id = p_campaign_id
      AND user_id = auth.uid()
      AND role = 'dm'
  );
$$;

-- 5. Enable Row Level Security (RLS)
ALTER TABLE public.profiles ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaigns ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.campaign_members ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.maps ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.tokens ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.characters ENABLE ROW LEVEL SECURITY;
ALTER TABLE public.chat_messages ENABLE ROW LEVEL SECURITY;

-- Profiles Policies
DROP POLICY IF EXISTS "Profiles viewable by authenticated users" ON public.profiles;
CREATE POLICY "Profiles viewable by authenticated users"
  ON public.profiles FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Users can insert own profile" ON public.profiles;
CREATE POLICY "Users can insert own profile"
  ON public.profiles FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = id);

DROP POLICY IF EXISTS "Users can update own profile" ON public.profiles;
CREATE POLICY "Users can update own profile"
  ON public.profiles FOR UPDATE
  TO authenticated
  USING (auth.uid() = id)
  WITH CHECK (auth.uid() = id);

-- Campaigns Policies
DROP POLICY IF EXISTS "Authenticated users can lookup campaigns" ON public.campaigns;
CREATE POLICY "Authenticated users can lookup campaigns"
  ON public.campaigns FOR SELECT
  TO authenticated
  USING (true);

DROP POLICY IF EXISTS "Authenticated users can create campaigns" ON public.campaigns;
CREATE POLICY "Authenticated users can create campaigns"
  ON public.campaigns FOR INSERT
  TO authenticated
  WITH CHECK (auth.uid() = dm_id);

DROP POLICY IF EXISTS "DMs can update their campaigns" ON public.campaigns;
CREATE POLICY "DMs can update their campaigns"
  ON public.campaigns FOR UPDATE
  TO authenticated
  USING (public.is_campaign_dm(id) OR auth.uid() = dm_id)
  WITH CHECK (public.is_campaign_dm(id) OR auth.uid() = dm_id);

DROP POLICY IF EXISTS "DMs can delete their campaigns" ON public.campaigns;
CREATE POLICY "DMs can delete their campaigns"
  ON public.campaigns FOR DELETE
  TO authenticated
  USING (auth.uid() = dm_id);

-- Campaign Members Policies
DROP POLICY IF EXISTS "Members can view campaign roster" ON public.campaign_members;
CREATE POLICY "Members can view campaign roster"
  ON public.campaign_members FOR SELECT
  TO authenticated
  USING (public.is_campaign_member(campaign_id) OR user_id = auth.uid());

DROP POLICY IF EXISTS "Users can join campaigns as self" ON public.campaign_members;
CREATE POLICY "Users can join campaigns as self"
  ON public.campaign_members FOR INSERT
  TO authenticated
  WITH CHECK (
    auth.uid() = user_id
    AND (
      role = 'player'
      OR (
        role = 'dm'
        AND EXISTS (
          SELECT 1 FROM public.campaigns c
          WHERE c.id = campaign_id AND c.dm_id = auth.uid()
        )
      )
    )
  );

DROP POLICY IF EXISTS "DMs can manage campaign members" ON public.campaign_members;
CREATE POLICY "DMs can manage campaign members"
  ON public.campaign_members FOR UPDATE
  TO authenticated
  USING (public.is_campaign_dm(campaign_id));

DROP POLICY IF EXISTS "Members can leave or DMs can kick" ON public.campaign_members;
CREATE POLICY "Members can leave or DMs can kick"
  ON public.campaign_members FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id OR public.is_campaign_dm(campaign_id));

-- Maps Policies
DROP POLICY IF EXISTS "Campaign members can view maps" ON public.maps;
CREATE POLICY "Campaign members can view maps"
  ON public.maps FOR SELECT
  TO authenticated
  USING (public.is_campaign_member(campaign_id));

DROP POLICY IF EXISTS "DMs can create maps" ON public.maps;
CREATE POLICY "DMs can create maps"
  ON public.maps FOR INSERT
  TO authenticated
  WITH CHECK (public.is_campaign_dm(campaign_id));

DROP POLICY IF EXISTS "DMs can update maps" ON public.maps;
CREATE POLICY "DMs can update maps"
  ON public.maps FOR UPDATE
  TO authenticated
  USING (public.is_campaign_dm(campaign_id))
  WITH CHECK (public.is_campaign_dm(campaign_id));

DROP POLICY IF EXISTS "DMs can delete maps" ON public.maps;
CREATE POLICY "DMs can delete maps"
  ON public.maps FOR DELETE
  TO authenticated
  USING (public.is_campaign_dm(campaign_id));

-- Tokens Policies
DROP POLICY IF EXISTS "Campaign members can view tokens" ON public.tokens;
CREATE POLICY "Campaign members can view tokens"
  ON public.tokens FOR SELECT
  TO authenticated
  USING (public.is_campaign_member(campaign_id));

DROP POLICY IF EXISTS "DMs can insert any token and players own token" ON public.tokens;
CREATE POLICY "DMs can insert any token and players own token"
  ON public.tokens FOR INSERT
  TO authenticated
  WITH CHECK (
    public.is_campaign_dm(campaign_id)
    OR (public.is_campaign_member(campaign_id) AND owner_id = auth.uid() AND is_npc = FALSE)
  );

DROP POLICY IF EXISTS "DMs update all tokens and players update assigned tokens" ON public.tokens;
CREATE POLICY "DMs update all tokens and players update assigned tokens"
  ON public.tokens FOR UPDATE
  TO authenticated
  USING (
    public.is_campaign_dm(campaign_id)
    OR (public.is_campaign_member(campaign_id) AND owner_id = auth.uid())
  )
  WITH CHECK (
    public.is_campaign_dm(campaign_id)
    OR (public.is_campaign_member(campaign_id) AND owner_id = auth.uid())
  );

DROP POLICY IF EXISTS "DMs can delete tokens" ON public.tokens;
CREATE POLICY "DMs can delete tokens"
  ON public.tokens FOR DELETE
  TO authenticated
  USING (public.is_campaign_dm(campaign_id));

-- Characters Policies
DROP POLICY IF EXISTS "Campaign members can view characters" ON public.characters;
CREATE POLICY "Campaign members can view characters"
  ON public.characters FOR SELECT
  TO authenticated
  USING (public.is_campaign_member(campaign_id));

DROP POLICY IF EXISTS "Users can create own character in campaign" ON public.characters;
CREATE POLICY "Users can create own character in campaign"
  ON public.characters FOR INSERT
  TO authenticated
  WITH CHECK (public.is_campaign_member(campaign_id) AND auth.uid() = user_id);

DROP POLICY IF EXISTS "Users update own character and DMs can update any" ON public.characters;
CREATE POLICY "Users update own character and DMs can update any"
  ON public.characters FOR UPDATE
  TO authenticated
  USING (
    (public.is_campaign_member(campaign_id) AND auth.uid() = user_id)
    OR public.is_campaign_dm(campaign_id)
  )
  WITH CHECK (
    (public.is_campaign_member(campaign_id) AND auth.uid() = user_id)
    OR public.is_campaign_dm(campaign_id)
  );

DROP POLICY IF EXISTS "Users or DMs can delete characters" ON public.characters;
CREATE POLICY "Users or DMs can delete characters"
  ON public.characters FOR DELETE
  TO authenticated
  USING (auth.uid() = user_id OR public.is_campaign_dm(campaign_id));

-- Chat Messages Policies
DROP POLICY IF EXISTS "Campaign members can read chat" ON public.chat_messages;
CREATE POLICY "Campaign members can read chat"
  ON public.chat_messages FOR SELECT
  TO authenticated
  USING (public.is_campaign_member(campaign_id));

DROP POLICY IF EXISTS "Campaign members can send chat messages" ON public.chat_messages;
CREATE POLICY "Campaign members can send chat messages"
  ON public.chat_messages FOR INSERT
  TO authenticated
  WITH CHECK (public.is_campaign_member(campaign_id) AND auth.uid() = user_id);

-- 6. Storage Bucket & Storage RLS Policies (vtt-assets)
INSERT INTO storage.buckets (id, name, public)
VALUES ('vtt-assets', 'vtt-assets', true)
ON CONFLICT (id) DO UPDATE SET public = true;

DROP POLICY IF EXISTS "Public read access for vtt-assets" ON storage.objects;
CREATE POLICY "Public read access for vtt-assets"
  ON storage.objects FOR SELECT
  TO public
  USING (bucket_id = 'vtt-assets');

DROP POLICY IF EXISTS "Authenticated users can upload to vtt-assets" ON storage.objects;
CREATE POLICY "Authenticated users can upload to vtt-assets"
  ON storage.objects FOR INSERT
  TO authenticated
  WITH CHECK (bucket_id = 'vtt-assets');

DROP POLICY IF EXISTS "Authenticated users can update vtt-assets" ON storage.objects;
CREATE POLICY "Authenticated users can update vtt-assets"
  ON storage.objects FOR UPDATE
  TO authenticated
  USING (bucket_id = 'vtt-assets');

DROP POLICY IF EXISTS "Authenticated users can delete vtt-assets" ON storage.objects;
CREATE POLICY "Authenticated users can delete vtt-assets"
  ON storage.objects FOR DELETE
  TO authenticated
  USING (bucket_id = 'vtt-assets');

-- 7. Realtime Replication Configuration
ALTER TABLE public.campaigns REPLICA IDENTITY FULL;
ALTER TABLE public.campaign_members REPLICA IDENTITY FULL;
ALTER TABLE public.maps REPLICA IDENTITY FULL;
ALTER TABLE public.tokens REPLICA IDENTITY FULL;
ALTER TABLE public.characters REPLICA IDENTITY FULL;
ALTER TABLE public.chat_messages REPLICA IDENTITY FULL;

DO $$
BEGIN
  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'campaigns'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.campaigns;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'campaign_members'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.campaign_members;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'maps'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.maps;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'tokens'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.tokens;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'characters'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.characters;
  END IF;

  IF NOT EXISTS (
    SELECT 1 FROM pg_publication_tables
    WHERE pubname = 'supabase_realtime' AND schemaname = 'public' AND tablename = 'chat_messages'
  ) THEN
    ALTER PUBLICATION supabase_realtime ADD TABLE public.chat_messages;
  END IF;
END $$;
