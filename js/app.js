import { supabase } from './config.js';
import { signInWithDiscord, signOutUser, restoreSession, syncDiscordProfile } from './auth.js';
import { VTTCanvasEngine } from './vtt-canvas.js';
import { MapMakerController } from './map-maker.js';
import { CharacterSheetController } from './character-sheet.js';
import { WebRTCVoiceManager } from './voice-webrtc.js';
import { CampaignRealtimeSync } from './realtime-sync.js';

class MappageddonApp {
  constructor() {
    this.user = null;
    this.profile = null;
    this.campaign = null;
    this.role = 'player';
    this.members = [];
    this.maps = [];
    this.activeMap = null;
    this.tokens = [];
    this.speakingUsers = new Set();

    // DOM Screens
    this.authView = document.getElementById('auth-view');
    this.lobbyView = document.getElementById('lobby-view');
    this.vttApp = document.getElementById('vtt-app');

    // Initialize Controllers
    this.canvasEngine = new VTTCanvasEngine(document.getElementById('vtt-canvas'), {
      onTokenMove: (token) => this._persistTokenPosition(token),
      onTokenDoubleClick: (token) => this._openTokenModal(token),
      onFogChange: (fogData) => this._persistFogData(fogData),
      onPingBroadcast: (coords) => {
        this.realtimeSync.broadcastPing({
          ...coords,
          userId: this.user?.id,
          sender: this.profile?.global_name || 'Adventurer'
        });
      },
      onMapMakerChange: () => {},
      onHudUpdate: ({ zoom, scaleFt, x, y }) => {
        const zEl = document.getElementById('hud-zoom');
        const gEl = document.getElementById('hud-grid-info');
        const cEl = document.getElementById('hud-coords');
        if (zEl) zEl.textContent = `${zoom}%`;
        if (gEl) gEl.textContent = `${scaleFt} ft / cell`;
        if (cEl) cEl.textContent = `${x}, ${y}`;
      }
    });

    this.mapMaker = new MapMakerController({
      canvasEngine: this.canvasEngine,
      onToast: (msg) => this.showToast(msg)
    });

    this.sheetController = new CharacterSheetController({
      onTriggerRoll: (expr, label) => this.executeAndPostRoll(expr, label),
      onToast: (msg) => this.showToast(msg)
    });

    this.voiceManager = new WebRTCVoiceManager({
      onSpeakingChange: (uid, speaking) => {
        if (speaking) this.speakingUsers.add(uid);
        else this.speakingUsers.delete(uid);
        this._updateSpeakingRingDOM(uid, speaking);
      },
      onPeerListChange: () => this._renderPartyRoster(),
      onToast: (msg) => this.showToast(msg)
    });

    this.realtimeSync = new CampaignRealtimeSync({
      onCampaignUpdate: (updated) => this._handleCampaignUpdate(updated),
      onMembersChanged: () => this._refreshMembers(),
      onMapEvent: (payload) => this._handleMapRealtime(payload),
      onTokenEvent: (payload) => this._handleTokenRealtime(payload),
      onChatInsert: (msg) => this._appendChatMessage(msg),
      onMapPing: (ping) => {
        if (ping.userId !== this.user?.id) {
          this.canvasEngine.addPing(ping.x, ping.y, '#38bdf8', ping.sender);
        }
      }
    });

    this._bindGlobalEvents();
  }

  async init() {
    const session = await restoreSession();
    if (session?.user) {
      await this._onAuthenticated(session.user);
    } else {
      this._showScreen('auth');
    }

    supabase.auth.onAuthStateChange(async (event, nextSession) => {
      if (event === 'SIGNED_IN' && nextSession?.user) {
        await this._onAuthenticated(nextSession.user);
      } else if (event === 'SIGNED_OUT') {
        await this._teardownCampaign();
        this.user = null;
        this.profile = null;
        this._showScreen('auth');
      }
    });
  }

  async _onAuthenticated(user) {
    this.user = user;
    this.profile = await syncDiscordProfile(user);

    const avatarEl = document.getElementById('lobby-user-avatar');
    const nameEl = document.getElementById('lobby-user-name');
    if (avatarEl && this.profile?.avatar_url) avatarEl.src = this.profile.avatar_url;
    if (nameEl) nameEl.textContent = this.profile?.global_name || this.profile?.username || 'Adventurer';

    this._showScreen('lobby');
    await this._loadUserCampaigns();
  }

  _showScreen(screen) {
    this.authView?.classList.toggle('hidden', screen !== 'auth');
    this.lobbyView?.classList.toggle('hidden', screen !== 'lobby');
    this.vttApp?.classList.toggle('hidden', screen !== 'vtt');
  }

  _bindGlobalEvents() {
    // Discord Login & Logout
    document.getElementById('btn-discord-login')?.addEventListener('click', async () => {
      try {
        await signInWithDiscord();
      } catch (err) {
        const errEl = document.getElementById('auth-error-msg');
        if (errEl) {
          errEl.textContent = err.message;
          errEl.classList.remove('hidden');
        }
      }
    });

    document.getElementById('btn-logout-lobby')?.addEventListener('click', () => signOutUser());

    // Create Campaign
    document.getElementById('form-create-campaign')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const name = document.getElementById('input-campaign-name').value.trim();
      const description = document.getElementById('input-campaign-desc').value.trim();
      if (!name) return;
      await this._createCampaign(name, description);
      e.target.reset();
    });

    // Join Campaign via 6-char invite code
    document.getElementById('form-join-campaign')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const code = document.getElementById('input-invite-code').value.trim().toUpperCase();
      if (code.length !== 6) {
        this.showToast('Invite code must be 6 characters.');
        return;
      }
      await this._joinCampaignByCode(code);
      e.target.reset();
    });

    // Return to Lobby
    document.getElementById('btn-back-lobby')?.addEventListener('click', async () => {
      await this._teardownCampaign();
      this._showScreen('lobby');
      await this._loadUserCampaigns();
    });

    // Copy Invite Code
    document.getElementById('btn-copy-invite')?.addEventListener('click', () => {
      if (!this.campaign?.invite_code) return;
      navigator.clipboard?.writeText(this.campaign.invite_code);
      this.showToast(`Copied invite code: ${this.campaign.invite_code}`);
    });

    // Sidebar Toggles
    document.getElementById('btn-toggle-left-sidebar')?.addEventListener('click', () => {
      document.getElementById('left-sidebar')?.classList.toggle('collapsed');
      setTimeout(() => this.canvasEngine._resizeCanvas(), 20);
    });

    document.getElementById('btn-toggle-right-sidebar')?.addEventListener('click', () => {
      document.getElementById('right-sidebar')?.classList.toggle('collapsed');
      setTimeout(() => this.canvasEngine._resizeCanvas(), 20);
    });

    // VTT Canvas Toolbar Tools
    document.querySelectorAll('#vtt-toolbar .tool-btn[data-tool]').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('#vtt-toolbar .tool-btn[data-tool]').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.canvasEngine.setTool(btn.dataset.tool);
      });
    });

    document.getElementById('fog-brush-size')?.addEventListener('input', (e) => {
      this.canvasEngine.fogBrushRadius = Number(e.target.value);
    });

    document.getElementById('btn-fog-reset')?.addEventListener('click', () => this.canvasEngine.resetAllFog());
    document.getElementById('btn-fog-clear')?.addEventListener('click', () => this.canvasEngine.clearAllFog());
    document.getElementById('btn-zoom-reset')?.addEventListener('click', () => this.canvasEngine.resetCamera());

    // DM Grid Type Switch
    document.getElementById('select-grid-type')?.addEventListener('change', async (e) => {
      if (this.role !== 'dm' || !this.activeMap) return;
      const grid_type = e.target.value;
      this.activeMap.grid_type = grid_type;
      await supabase.from('maps').update({ grid_type }).eq('id', this.activeMap.id);
    });

    // DM Background Image Upload
    document.getElementById('input-map-bg-upload')?.addEventListener('change', async (e) => {
      const file = e.target.files?.[0];
      if (!file || this.role !== 'dm' || !this.activeMap) return;
      this.showToast('Uploading battlemap background...');
      const url = await this.canvasEngine.uploadImageToStorage(file, `campaigns/${this.campaign.id}/maps`);
      this.activeMap.background_url = url;
      await this.canvasEngine.setMap(this.activeMap);
      await supabase.from('maps').update({ background_url: url }).eq('id', this.activeMap.id);
      this.showToast('Battlemap background updated.');
      e.target.value = '';
    });

    // Active Map Switcher & New Map Modal
    document.getElementById('select-active-map')?.addEventListener('change', async (e) => {
      if (this.role !== 'dm' || !this.campaign) return;
      const nextMapId = e.target.value;
      await supabase.from('campaigns').update({ active_map_id: nextMapId }).eq('id', this.campaign.id);
    });

    document.getElementById('btn-new-map')?.addEventListener('click', () => {
      document.getElementById('modal-new-map')?.classList.remove('hidden');
    });

    document.getElementById('btn-close-new-map')?.addEventListener('click', () => {
      document.getElementById('modal-new-map')?.classList.add('hidden');
    });

    document.getElementById('form-new-map')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this._createNewMap();
      e.target.reset();
      document.getElementById('modal-new-map')?.classList.add('hidden');
    });

    // Token Modal
    document.getElementById('btn-open-spawn-token')?.addEventListener('click', () => this._openTokenModal(null));
    document.getElementById('btn-close-token-modal')?.addEventListener('click', () => {
      document.getElementById('modal-token')?.classList.add('hidden');
    });
    document.getElementById('form-token')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      await this._saveTokenFromModal();
    });
    document.getElementById('btn-delete-token')?.addEventListener('click', async () => {
      const id = document.getElementById('token-edit-id').value;
      if (!id) return;
      await supabase.from('tokens').delete().eq('id', id);
      document.getElementById('modal-token')?.classList.add('hidden');
    });

    // Quick Dice Buttons & Chat Form
    document.querySelectorAll('.dice-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        const expr = btn.dataset.dice;
        this.executeAndPostRoll(expr, `Quick Roll (${expr})`);
      });
    });

    document.getElementById('form-chat-send')?.addEventListener('submit', async (e) => {
      e.preventDefault();
      const input = document.getElementById('input-chat-message');
      const text = input.value.trim();
      if (!text) return;
      input.value = '';
      await this._handleChatInput(text);
    });
  }

  _generateInviteCode() {
    const chars = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
    let code = '';
    for (let i = 0; i < 6; i++) {
      code += chars[Math.floor(Math.random() * chars.length)];
    }
    return code;
  }

  async _loadUserCampaigns() {
    const listEl = document.getElementById('campaign-list');
    if (!listEl || !this.user) return;

    const { data, error } = await supabase
      .from('campaign_members')
      .select('role, campaigns (*)')
      .eq('user_id', this.user.id);

    if (error) {
      listEl.innerHTML = `<p class="error-text">${error.message}</p>`;
      return;
    }

    const items = (data || []).filter((row) => row.campaigns);
    if (items.length === 0) {
      listEl.innerHTML = `<p class="muted">No campaigns yet. Create one as DM or enter an invite code above.</p>`;
      return;
    }

    listEl.innerHTML = items.map(({ role, campaigns: c }) => `
      <div class="campaign-item-card">
        <div>
          <div class="campaign-item-top">
            <span class="campaign-item-title">${this._esc(c.name)}</span>
            <span class="badge ${role === 'dm' ? 'badge-dm' : 'badge-player'}">${role.toUpperCase()}</span>
          </div>
          <p class="muted-sm" style="margin-top:0.35rem;">${this._esc(c.description || 'No description')}</p>
        </div>
        <div style="display:flex;justify-content:space-between;align-items:center;">
          <span class="muted-sm">Code: <strong>${c.invite_code}</strong></span>
          <button class="btn btn-primary btn-sm" data-enter-campaign="${c.id}">Enter Table →</button>
        </div>
      </div>
    `).join('');

    listEl.querySelectorAll('[data-enter-campaign]').forEach((btn) => {
      btn.addEventListener('click', () => this.enterCampaign(btn.dataset.enterCampaign));
    });
  }

  async _createCampaign(name, description) {
    const invite_code = this._generateInviteCode();

    const { data: campaign, error } = await supabase
      .from('campaigns')
      .insert({
        name,
        description,
        invite_code,
        dm_id: this.user.id
      })
      .select()
      .single();

    if (error) {
      this.showToast(`Failed to create campaign: ${error.message}`);
      return;
    }

    await supabase.from('campaign_members').insert({
      campaign_id: campaign.id,
      user_id: this.user.id,
      role: 'dm'
    });

    // Create default starter map
    const { data: starterMap } = await supabase
      .from('maps')
      .insert({
        campaign_id: campaign.id,
        name: 'Starter Tavern & Courtyard',
        grid_type: 'square',
        grid_size: 60,
        grid_scale_ft: 5
      })
      .select()
      .single();

    if (starterMap) {
      await supabase
        .from('campaigns')
        .update({ active_map_id: starterMap.id })
        .eq('id', campaign.id);
    }

    await this.enterCampaign(campaign.id);
  }

  async _joinCampaignByCode(code) {
    const { data: campaign, error } = await supabase
      .from('campaigns')
      .select('*')
      .eq('invite_code', code)
      .maybeSingle();

    if (error || !campaign) {
      this.showToast('Invalid invite code. Check with your DM.');
      return;
    }

    const { error: joinErr } = await supabase
      .from('campaign_members')
      .upsert(
        {
          campaign_id: campaign.id,
          user_id: this.user.id,
          role: campaign.dm_id === this.user.id ? 'dm' : 'player'
        },
        { onConflict: 'campaign_id,user_id' }
      );

    if (joinErr) {
      this.showToast(`Could not join campaign: ${joinErr.message}`);
      return;
    }

    await this.enterCampaign(campaign.id);
  }

  async enterCampaign(campaignId) {
    const { data: campaign, error } = await supabase
      .from('campaigns')
      .select('*')
      .eq('id', campaignId)
      .single();

    if (error || !campaign) {
      this.showToast('Unable to load campaign.');
      return;
    }

    this.campaign = campaign;
    await this._refreshMembers();

    const myMember = this.members.find((m) => m.user_id === this.user.id);
    this.role = myMember?.role || (campaign.dm_id === this.user.id ? 'dm' : 'player');

    // Apply role-based UI visibility
    document.querySelectorAll('.dm-only').forEach((el) => {
      el.classList.toggle('hidden', this.role !== 'dm');
    });

    const roleBadge = document.getElementById('role-badge');
    if (roleBadge) {
      roleBadge.textContent = this.role.toUpperCase();
      roleBadge.className = `badge ${this.role === 'dm' ? 'badge-dm' : 'badge-player'}`;
    }

    document.getElementById('active-campaign-name').textContent = campaign.name;
    document.getElementById('active-invite-code').textContent = campaign.invite_code;

    this.canvasEngine.setContext({ userId: this.user.id, role: this.role });
    this.voiceManager.configure(campaign.id, this.user.id);
    await this.sheetController.loadForCampaign(
      campaign.id,
      this.user.id,
      this.profile?.global_name || 'Adventurer'
    );

    this._showScreen('vtt');
    this.canvasEngine._resizeCanvas();

    await this._loadCampaignMaps();
    await this._loadChatHistory();
    await this.realtimeSync.subscribe(campaign.id);
  }

  async _teardownCampaign() {
    this.mapMaker.setOpen(false);
    await this.voiceManager.leaveRoom();
    await this.realtimeSync.teardown();
    this.campaign = null;
    this.activeMap = null;
    this.maps = [];
    this.tokens = [];
    this.speakingUsers.clear();
  }

  async _refreshMembers() {
    if (!this.campaign) return;
    const { data } = await supabase
      .from('campaign_members')
      .select('user_id, role, profiles (id, username, global_name, avatar_url)')
      .eq('campaign_id', this.campaign.id);

    this.members = (data || []).map((row) => ({
      user_id: row.user_id,
      role: row.role,
      profile: row.profiles || { global_name: 'Adventurer', avatar_url: '' }
    }));

    this._renderPartyRoster();
  }

  _renderPartyRoster() {
    const listEl = document.getElementById('party-roster-list');
    const countEl = document.getElementById('member-count');
    if (countEl) countEl.textContent = String(this.members.length);
    if (!listEl) return;

    listEl.innerHTML = this.members.map((m) => {
      const name = m.profile.global_name || m.profile.username || 'Adventurer';
      const avatar = m.profile.avatar_url || 'https://cdn.discordapp.com/embed/avatars/0.png';
      const isSpeaking = this.speakingUsers.has(m.user_id);
      const isSelf = m.user_id === this.user?.id;
      const inVoice = !isSelf && this.voiceManager.hasConnectedPeer(m.user_id);

      return `
        <li class="roster-item">
          <div class="roster-item-main">
            <div class="roster-user-info">
              <div class="voice-avatar-wrap ${isSpeaking ? 'speaking' : ''}" data-voice-ring="${m.user_id}">
                <img src="${this._esc(avatar)}" alt="${this._esc(name)}" />
              </div>
              <span class="roster-name">${this._esc(name)} ${isSelf ? '(You)' : ''}</span>
            </div>
            <span class="badge ${m.role === 'dm' ? 'badge-dm' : 'badge-player'}">${m.role.toUpperCase()}</span>
          </div>
          ${inVoice ? `
            <div class="volume-slider-row">
              <span>🔊</span>
              <input type="range" min="0" max="100" value="100" data-peer-vol="${m.user_id}" />
            </div>
          ` : ''}
        </li>
      `;
    }).join('');

    listEl.querySelectorAll('[data-peer-vol]').forEach((slider) => {
      slider.addEventListener('input', (e) => {
        const peerId = e.target.dataset.peerVol;
        this.voiceManager.setPeerVolume(peerId, Number(e.target.value) / 100);
      });
    });
  }

  _updateSpeakingRingDOM(userId, speaking) {
    const wrap = document.querySelector(`[data-voice-ring="${userId}"]`);
    if (wrap) {
      wrap.classList.toggle('speaking', speaking);
    }
  }

  async _loadCampaignMaps() {
    if (!this.campaign) return;
    const { data } = await supabase
      .from('maps')
      .select('*')
      .eq('campaign_id', this.campaign.id)
      .order('created_at', { ascending: true });

    this.maps = data || [];
    this._renderMapSelector();

    const targetMap =
      this.maps.find((m) => m.id === this.campaign.active_map_id) ||
      this.maps[0] ||
      null;

    if (targetMap) {
      await this._activateMap(targetMap);
    }
  }

  _renderMapSelector() {
    const sel = document.getElementById('select-active-map');
    if (!sel) return;
    sel.innerHTML = this.maps
      .map((m) => `<option value="${m.id}" ${m.id === this.activeMap?.id ? 'selected' : ''}>${this._esc(m.name)}</option>`)
      .join('');
    sel.disabled = this.role !== 'dm';
  }

  async _activateMap(map) {
    this.activeMap = map;
    this._renderMapSelector();

    const gridSel = document.getElementById('select-grid-type');
    if (gridSel) gridSel.value = map.grid_type || 'square';

    await this.canvasEngine.setMap(map);
    await this._loadMapTokens(map.id);
  }

  async _createNewMap() {
    if (this.role !== 'dm' || !this.campaign) return;
    const name = document.getElementById('new-map-name').value.trim();
    const grid_type = document.getElementById('new-map-grid-type').value;
    const grid_size = Number(document.getElementById('new-map-grid-size').value) || 60;
    const width = Number(document.getElementById('new-map-width').value) || 2400;
    const height = Number(document.getElementById('new-map-height').value) || 1800;

    const { data: newMap, error } = await supabase
      .from('maps')
      .insert({
        campaign_id: this.campaign.id,
        name,
        grid_type,
        grid_size,
        width,
        height
      })
      .select()
      .single();

    if (error) {
      this.showToast(`Map creation error: ${error.message}`);
      return;
    }

    await supabase.from('campaigns').update({ active_map_id: newMap.id }).eq('id', this.campaign.id);
    this.showToast(`Created & switched to "${newMap.name}".`);
  }

  async _loadMapTokens(mapId) {
    const { data } = await supabase
      .from('tokens')
      .select('*')
      .eq('map_id', mapId)
      .order('created_at', { ascending: true });

    this.tokens = data || [];
    this.canvasEngine.setTokens(this.tokens);
    this._renderTokenSidebar();
  }

  _renderTokenSidebar() {
    const listEl = document.getElementById('token-list');
    if (!listEl) return;

    listEl.innerHTML = this.tokens.map((t) => {
      const canEdit = this.role === 'dm' || t.owner_id === this.user?.id;
      return `
        <li class="token-item">
          <div class="token-item-left">
            <span class="token-swatch" style="background:${this._esc(t.color)};"></span>
            <div>
              <div class="token-item-name">${this._esc(t.name)}</div>
              <div class="token-item-meta">HP ${t.hp_current}/${t.hp_max} • AC ${t.ac}</div>
            </div>
          </div>
          ${canEdit ? `<button class="btn btn-xs btn-ghost" data-edit-token="${t.id}">Edit</button>` : ''}
        </li>
      `;
    }).join('');

    listEl.querySelectorAll('[data-edit-token]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const tok = this.tokens.find((x) => x.id === btn.dataset.editToken);
        if (tok) this._openTokenModal(tok);
      });
    });
  }

  _openTokenModal(token = null) {
    const modal = document.getElementById('modal-token');
    const titleEl = document.getElementById('token-modal-title');
    const delBtn = document.getElementById('btn-delete-token');
    const ownerGroup = document.getElementById('token-owner-group');
    const ownerSelect = document.getElementById('token-owner-select');

    if (ownerSelect) {
      ownerSelect.innerHTML = this.members.map((m) => {
        const label = m.profile.global_name || m.profile.username || 'Player';
        return `<option value="${m.user_id}">${this._esc(label)} (${m.role.toUpperCase()})</option>`;
      }).join('');
    }

    if (ownerGroup) {
      ownerGroup.classList.toggle('hidden', this.role !== 'dm');
    }

    if (token) {
      titleEl.textContent = `♟️ Edit ${token.name}`;
      document.getElementById('token-edit-id').value = token.id;
      document.getElementById('token-name').value = token.name;
      document.getElementById('token-color').value = token.color || '#d97706';
      document.getElementById('token-size').value = String(token.size_cells || 1);
      document.getElementById('token-hp-current').value = token.hp_current;
      document.getElementById('token-hp-max').value = token.hp_max;
      document.getElementById('token-ac').value = token.ac;
      document.getElementById('token-conditions').value = (token.conditions || []).join(', ');
      document.getElementById('token-is-npc').checked = Boolean(token.is_npc);
      if (ownerSelect && token.owner_id) ownerSelect.value = token.owner_id;
      delBtn?.classList.toggle('hidden', this.role !== 'dm');
    } else {
      titleEl.textContent = '♟️ Spawn New Token';
      document.getElementById('token-edit-id').value = '';
      document.getElementById('token-name').value = this.sheetController.sheet?.name || 'Adventurer';
      document.getElementById('token-color').value = '#d97706';
      document.getElementById('token-size').value = '1';
      document.getElementById('token-hp-current').value = this.sheetController.sheet?.hpCurrent || 24;
      document.getElementById('token-hp-max').value = this.sheetController.sheet?.hpMax || 24;
      document.getElementById('token-ac').value = this.sheetController.sheet?.ac || 15;
      document.getElementById('token-conditions').value = '';
      document.getElementById('token-is-npc').checked = false;
      if (ownerSelect) ownerSelect.value = this.user.id;
      delBtn?.classList.add('hidden');
    }

    modal?.classList.remove('hidden');
  }

  async _saveTokenFromModal() {
    if (!this.activeMap || !this.campaign) return;
    const editId = document.getElementById('token-edit-id').value;
    const fileInput = document.getElementById('token-avatar-file');
    const file = fileInput?.files?.[0];

    let avatar_url = undefined;
    if (file) {
      avatar_url = await this.canvasEngine.uploadImageToStorage(file, `campaigns/${this.campaign.id}/tokens`);
      fileInput.value = '';
    }

    const conditions = document.getElementById('token-conditions').value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean);

    const owner_id =
      this.role === 'dm'
        ? document.getElementById('token-owner-select').value
        : this.user.id;

    const payload = {
      name: document.getElementById('token-name').value.trim() || 'Adventurer',
      color: document.getElementById('token-color').value,
      size_cells: Number(document.getElementById('token-size').value) || 1,
      hp_current: Number(document.getElementById('token-hp-current').value) || 0,
      hp_max: Math.max(1, Number(document.getElementById('token-hp-max').value) || 1),
      ac: Number(document.getElementById('token-ac').value) || 10,
      conditions,
      owner_id,
      is_npc: this.role === 'dm' ? document.getElementById('token-is-npc').checked : false,
      updated_at: new Date().toISOString()
    };

    if (avatar_url !== undefined) {
      payload.avatar_url = avatar_url;
    }

    if (editId) {
      const { error } = await supabase.from('tokens').update(payload).eq('id', editId);
      if (error) this.showToast(`Token update error: ${error.message}`);
    } else {
      const center = this.canvasEngine.snapToGrid(300, 300);
      const { error } = await supabase.from('tokens').insert({
        ...payload,
        map_id: this.activeMap.id,
        campaign_id: this.campaign.id,
        x: center.x,
        y: center.y
      });
      if (error) this.showToast(`Token spawn error: ${error.message}`);
    }

    document.getElementById('modal-token')?.classList.add('hidden');
  }

  async _persistTokenPosition(token) {
    await supabase
      .from('tokens')
      .update({ x: token.x, y: token.y, updated_at: new Date().toISOString() })
      .eq('id', token.id);
  }

  async _persistFogData(fogData) {
    if (this.role !== 'dm' || !this.activeMap) return;
    await supabase
      .from('maps')
      .update({ fog_data: fogData, updated_at: new Date().toISOString() })
      .eq('id', this.activeMap.id);
  }

  // Realtime Event Handlers
  async _handleCampaignUpdate(updated) {
    if (!updated) return;
    const prevMapId = this.campaign?.active_map_id;
    this.campaign = { ...this.campaign, ...updated };
    if (updated.active_map_id && updated.active_map_id !== prevMapId) {
      await this._loadCampaignMaps();
    }
  }

  async _handleMapRealtime(payload) {
    if (payload.eventType === 'INSERT') {
      await this._loadCampaignMaps();
      return;
    }
    if (payload.eventType === 'UPDATE' && payload.new?.id === this.activeMap?.id) {
      this.activeMap = { ...this.activeMap, ...payload.new };
      const gridSel = document.getElementById('select-grid-type');
      if (gridSel) gridSel.value = this.activeMap.grid_type || 'square';
      await this.canvasEngine.setMap(this.activeMap);
    }
  }

  _handleTokenRealtime(payload) {
    if (!this.activeMap) return;
    if (payload.eventType === 'INSERT' && payload.new.map_id === this.activeMap.id) {
      if (!this.tokens.some((t) => t.id === payload.new.id)) {
        this.tokens.push(payload.new);
      }
    } else if (payload.eventType === 'UPDATE' && payload.new.map_id === this.activeMap.id) {
      const idx = this.tokens.findIndex((t) => t.id === payload.new.id);
      if (idx >= 0) this.tokens[idx] = payload.new;
      else this.tokens.push(payload.new);
    } else if (payload.eventType === 'DELETE') {
      this.tokens = this.tokens.filter((t) => t.id !== payload.old.id);
    }
    this.canvasEngine.setTokens(this.tokens);
    this._renderTokenSidebar();
  }

  // Chat & Dice Roll Engine
  async _loadChatHistory() {
    const feedEl = document.getElementById('chat-feed');
    if (!feedEl || !this.campaign) return;
    feedEl.innerHTML = '';

    const { data } = await supabase
      .from('chat_messages')
      .select('*')
      .eq('campaign_id', this.campaign.id)
      .order('created_at', { ascending: false })
      .limit(50);

    const chronological = (data || []).reverse();
    for (const msg of chronological) {
      this._appendChatMessage(msg);
    }
  }

  async _handleChatInput(text) {
    if (text.startsWith('/roll ') || text.startsWith('/r ')) {
      const expr = text.replace(/^\/(roll|r)\s+/i, '').trim();
      await this.executeAndPostRoll(expr, `Roll (${expr})`);
      return;
    }

    await supabase.from('chat_messages').insert({
      campaign_id: this.campaign.id,
      user_id: this.user.id,
      sender_name: this.profile?.global_name || this.profile?.username || 'Adventurer',
      sender_avatar: this.profile?.avatar_url || '',
      message_type: 'chat',
      content: text
    });
  }

  parseAndRollDice(expression) {
    const clean = String(expression).replace(/\s+/g, '');
    const tokenRegex = /([+-]?)(\d*)d(\d+)|([+-]?\d+)/gi;
    let match;
    let total = 0;
    const parts = [];
    let isCrit = false;
    let isFumble = false;

    while ((match = tokenRegex.exec(clean)) !== null) {
      if (match[3]) {
        const sign = match[1] === '-' ? -1 : 1;
        const count = Math.min(50, Math.max(1, Number(match[2] || 1)));
        const sides = Math.min(1000, Math.max(2, Number(match[3])));
        const rolls = [];
        for (let i = 0; i < count; i++) {
          const r = Math.floor(Math.random() * sides) + 1;
          rolls.push(r);
          total += sign * r;
          if (count === 1 && sides === 20) {
            if (r === 20) isCrit = true;
            if (r === 1) isFumble = true;
          }
        }
        parts.push(`${sign < 0 ? '-' : ''}[${rolls.join(', ')}]`);
      } else if (match[4]) {
        const mod = Number(match[4]);
        total += mod;
        parts.push(mod >= 0 ? `+${mod}` : `${mod}`);
      }
    }

    if (parts.length === 0) {
      return null;
    }

    return {
      expression: clean,
      breakdown: parts.join(' '),
      total,
      isCrit,
      isFumble
    };
  }

  async executeAndPostRoll(expression, label) {
    if (!this.campaign || !this.user) return;
    const roll = this.parseAndRollDice(expression);
    if (!roll) {
      this.showToast(`Invalid dice formula: "${expression}"`);
      return;
    }

    await supabase.from('chat_messages').insert({
      campaign_id: this.campaign.id,
      user_id: this.user.id,
      sender_name: this.profile?.global_name || this.profile?.username || 'Adventurer',
      sender_avatar: this.profile?.avatar_url || '',
      message_type: 'roll',
      content: label,
      roll_data: roll
    });
  }

  _appendChatMessage(msg) {
    const feedEl = document.getElementById('chat-feed');
    if (!feedEl || !msg) return;
    if (feedEl.querySelector(`[data-msg-id="${msg.id}"]`)) return;

    const time = new Date(msg.created_at).toLocaleTimeString([], { hour: '2-digit', minute: '2-digit' });
    const div = document.createElement('div');
    div.className = `chat-msg ${msg.message_type || 'chat'}`;
    div.dataset.msgId = msg.id;

    let bodyHtml = `<div>${this._esc(msg.content)}</div>`;
    if (msg.message_type === 'roll' && msg.roll_data) {
      const r = msg.roll_data;
      const totalClass = r.isCrit ? 'roll-total crit' : r.isFumble ? 'roll-total fumble' : 'roll-total';
      bodyHtml += `
        <div class="roll-box">
          <span class="roll-formula">${this._esc(r.expression)} → ${this._esc(r.breakdown)}</span>
          <span class="${totalClass}">${r.total}</span>
        </div>
      `;
    }

    div.innerHTML = `
      <div class="chat-msg-head">
        <span class="chat-sender">${this._esc(msg.sender_name)}</span>
        <span class="chat-time">${time}</span>
      </div>
      ${bodyHtml}
    `;

    feedEl.appendChild(div);
    feedEl.scrollTop = feedEl.scrollHeight;
  }

  showToast(message) {
    const container = document.getElementById('toast-container');
    if (!container) return;
    const toast = document.createElement('div');
    toast.className = 'toast';
    toast.textContent = message;
    container.appendChild(toast);
    setTimeout(() => toast.remove(), 3400);
  }

  _esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}

const app = new MappageddonApp();
app.init();
