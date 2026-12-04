# Mappageddon 2.0

Zero-build D&D 5e Virtual Tabletop (VTT), tactical Map Maker, character sheet builder, and P2P WebRTC voice arena designed for GitHub Pages and Supabase.

## Deployment Checklist

### 1. Configure Supabase Database & Storage
1. Open your Supabase project (`https://btqhddmknmpbvmhtxvgr.supabase.co`) and navigate to **SQL Editor**.
2. Paste the entire contents of `schema.sql` and click **Run**. This creates all 7 tables (`profiles`, `campaigns`, `campaign_members`, `maps`, `tokens`, `characters`, `chat_messages`), the Discord OAuth profile trigger, Row Level Security (RLS) policies, Realtime publication entries, and the `vtt-assets` public storage bucket.
3. Confirm under **Storage → Buckets** that `vtt-assets` exists and is marked **Public**.
4. Under **Authentication → Providers → Discord**, enable Discord OAuth and verify the Redirect URL includes:
   - `https://btqhddmknmpbvmhtxvgr.supabase.co/auth/v1/callback`
   - Under **Authentication → URL Configuration**, set **Site URL** to `https://jgforge.github.io/Mappageddon-2.0/` and add `https://jgforge.github.io/Mappageddon-2.0/**` to **Redirect URLs**.

### 2. Deploy to GitHub Pages
1. Extract `mappageddon-2.0-v2.zip` directly into the root of the `Mappageddon-2.0` repository so `index.html`, `styles.css`, `schema.sql`, `README.md`, and `js/` sit at the repository root.
2. Commit and push to the `main` branch:
   ```bash
   git add .
   git commit -m "Deploy Mappageddon 2.0 VTT"
   git push origin main
   ```
3. In **GitHub → Settings → Pages**, verify **Source** is set to **Deploy from a branch** (`main` / `/ (root)`).
4. Launch `https://jgforge.github.io/Mappageddon-2.0/`.
