import { supabase, STORAGE_BUCKET } from './config.js';

const TERRAIN_PALETTE = {
  stone: '#334155',
  grass: '#15803d',
  water: '#0369a1',
  lava: '#dc2626',
  wood: '#78350f',
  sand: '#ca8a04'
};

export class VTTCanvasEngine {
  constructor(canvas, options = {}) {
    this.canvas = canvas;
    this.ctx = canvas.getContext('2d');
    this.onTokenMove = options.onTokenMove || (() => {});
    this.onTokenDoubleClick = options.onTokenDoubleClick || (() => {});
    this.onFogChange = options.onFogChange || (() => {});
    this.onPingBroadcast = options.onPingBroadcast || (() => {});
    this.onMapMakerChange = options.onMapMakerChange || (() => {});
    this.onHudUpdate = options.onHudUpdate || (() => {});

    this.userId = null;
    this.role = 'player';
    this.map = null;
    this.tokens = [];
    this.bgImage = null;
    this.tokenImages = new Map();

    // Camera state
    this.camera = { x: 80, y: 60, zoom: 0.65 };

    // Interaction state
    this.activeTool = 'select'; // select | pan | ruler | ping | fog-reveal | fog-hide
    this.mapMakerActive = false;
    this.mmTool = 'tile'; // tile | wall | marker | erase
    this.mmTerrain = 'stone';
    this.mmMarkerIcon = '🔥';
    this.fogBrushRadius = 90;

    this.isDragging = false;
    this.dragMode = null; // pan | token | fog | ruler | mm-tile | mm-wall
    this.dragToken = null;
    this.dragOffset = { x: 0, y: 0 };
    this.lastMouse = { x: 0, y: 0 };
    this.pointerWorld = { x: 0, y: 0 };
    this.rulerStart = null;
    this.rulerEnd = null;
    this.wallDraftStart = null;
    this.pings = [];

    // Offscreen fog layer
    this.fogCanvas = document.createElement('canvas');
    this.fogCtx = this.fogCanvas.getContext('2d');
    this._fogDirty = false;
    this._fogSyncTimer = null;

    this._bindEvents();
    this._startRenderLoop();
  }

  setContext({ userId, role }) {
    this.userId = userId;
    this.role = role;
  }

  setTool(tool) {
    this.activeTool = tool;
    this.rulerStart = null;
    this.rulerEnd = null;
    if (tool === 'pan') {
      this.canvas.style.cursor = 'grab';
    } else if (tool === 'ruler' || tool === 'ping' || tool.startsWith('fog-')) {
      this.canvas.style.cursor = 'crosshair';
    } else {
      this.canvas.style.cursor = 'default';
    }
  }

  setMapMakerMode(enabled) {
    this.mapMakerActive = enabled && this.role === 'dm';
    this.wallDraftStart = null;
    this.canvas.style.cursor = this.mapMakerActive ? 'crosshair' : 'default';
  }

  async setMap(map) {
    this.map = map;
    if (!map) return;

    const w = map.width || 2400;
    const h = map.height || 1800;
    this.fogCanvas.width = w;
    this.fogCanvas.height = h;

    if (map.background_url) {
      await this._loadBackgroundImage(map.background_url);
    } else {
      this.bgImage = null;
    }

    this.rebuildFogLayer();
    this._emitHud();
  }

  setTokens(tokens) {
    this.tokens = Array.isArray(tokens) ? [...tokens] : [];
    for (const t of this.tokens) {
      if (t.avatar_url && !this.tokenImages.has(t.avatar_url)) {
        const img = new Image();
        img.crossOrigin = 'anonymous';
        img.src = t.avatar_url;
        this.tokenImages.set(t.avatar_url, img);
      }
    }
  }

  _loadBackgroundImage(url) {
    return new Promise((resolve) => {
      const img = new Image();
      img.crossOrigin = 'anonymous';
      img.onload = () => {
        this.bgImage = img;
        resolve(true);
      };
      img.onerror = () => {
        this.bgImage = null;
        resolve(false);
      };
      img.src = url;
    });
  }

  async uploadImageToStorage(file, folder = 'maps') {
    const ext = (file.name.split('.').pop() || 'png').toLowerCase();
    const path = `${folder}/${Date.now()}-${Math.random().toString(36).slice(2, 8)}.${ext}`;

    try {
      const { error } = await supabase.storage
        .from(STORAGE_BUCKET)
        .upload(path, file, { cacheControl: '3600', upsert: true });

      if (!error) {
        const { data } = supabase.storage.from(STORAGE_BUCKET).getPublicUrl(path);
        if (data?.publicUrl) {
          return data.publicUrl;
        }
      }
    } catch (err) {
      console.warn('Storage upload failed, falling back to Data URL:', err);
    }

    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = reject;
      reader.readAsDataURL(file);
    });
  }

  rebuildFogLayer() {
    if (!this.map) return;
    const w = this.fogCanvas.width;
    const h = this.fogCanvas.height;
    const ctx = this.fogCtx;

    ctx.globalCompositeOperation = 'source-over';
    ctx.clearRect(0, 0, w, h);

    const fog = this.map.fog_data || { enabled: true, revealed: [] };
    if (!fog.enabled) return;

    ctx.fillStyle = '#05070b';
    ctx.fillRect(0, 0, w, h);

    if (Array.isArray(fog.revealed)) {
      for (const stroke of fog.revealed) {
        if (stroke.mode === 'hide') {
          ctx.globalCompositeOperation = 'source-over';
          ctx.fillStyle = '#05070b';
        } else {
          ctx.globalCompositeOperation = 'destination-out';
          ctx.fillStyle = 'rgba(0,0,0,1)';
        }
        ctx.beginPath();
        ctx.arc(stroke.x, stroke.y, stroke.r || 80, 0, Math.PI * 2);
        ctx.fill();
      }
    }
    ctx.globalCompositeOperation = 'source-over';
  }

  resetAllFog() {
    if (!this.map || this.role !== 'dm') return;
    this.map.fog_data = { enabled: true, revealed: [] };
    this.rebuildFogLayer();
    this.onFogChange(this.map.fog_data);
  }

  clearAllFog() {
    if (!this.map || this.role !== 'dm') return;
    this.map.fog_data = { enabled: false, revealed: [] };
    this.rebuildFogLayer();
    this.onFogChange(this.map.fog_data);
  }

  addPing(x, y, color = '#f59e0b', label = '') {
    this.pings.push({
      x,
      y,
      color,
      label,
      createdAt: performance.now(),
      duration: 2400
    });
  }

  resetCamera() {
    this.camera = { x: 60, y: 60, zoom: 0.65 };
    this._emitHud();
  }

  screenToWorld(clientX, clientY) {
    const rect = this.canvas.getBoundingClientRect();
    const sx = clientX - rect.left;
    const sy = clientY - rect.top;
    return {
      x: (sx - this.camera.x) / this.camera.zoom,
      y: (sy - this.camera.y) / this.camera.zoom
    };
  }

  snapToGrid(wx, wy) {
    if (!this.map || this.map.grid_type === 'none') {
      return { x: Math.round(wx), y: Math.round(wy) };
    }
    const g = this.map.grid_size || 60;
    if (this.map.grid_type === 'square') {
      const col = Math.floor(wx / g);
      const row = Math.floor(wy / g);
      return {
        x: col * g + g / 2,
        y: row * g + g / 2
      };
    }
    // Hex pointy-top snap approximation
    const hexW = Math.sqrt(3) * (g * 0.58);
    const hexH = 1.5 * (g * 0.58);
    const row = Math.round(wy / hexH);
    const xOffset = (row % 2 !== 0) ? hexW / 2 : 0;
    const col = Math.round((wx - xOffset) / hexW);
    return {
      x: Math.round(col * hexW + xOffset),
      y: Math.round(row * hexH)
    };
  }

  canControlToken(token) {
    if (!token) return false;
    if (this.role === 'dm') return true;
    return token.owner_id === this.userId;
  }

  findTokenAt(wx, wy) {
    const g = this.map?.grid_size || 60;
    for (let i = this.tokens.length - 1; i >= 0; i--) {
      const t = this.tokens[i];
      if (t.hidden_from_players && this.role !== 'dm') continue;
      const radius = ((t.size_cells || 1) * g) * 0.45;
      const dx = wx - t.x;
      const dy = wy - t.y;
      if (dx * dx + dy * dy <= radius * radius) {
        return t;
      }
    }
    return null;
  }

  _bindEvents() {
    window.addEventListener('resize', () => this._resizeCanvas());
    this._resizeCanvas();

    this.canvas.addEventListener('wheel', (e) => {
      e.preventDefault();
      const rect = this.canvas.getBoundingClientRect();
      const mx = e.clientX - rect.left;
      const my = e.clientY - rect.top;

      const factor = e.deltaY < 0 ? 1.12 : 0.89;
      const nextZoom = Math.min(3.0, Math.max(0.2, this.camera.zoom * factor));

      this.camera.x = mx - ((mx - this.camera.x) / this.camera.zoom) * nextZoom;
      this.camera.y = my - ((my - this.camera.y) / this.camera.zoom) * nextZoom;
      this.camera.zoom = nextZoom;
      this._emitHud();
    }, { passive: false });

    this.canvas.addEventListener('mousedown', (e) => {
      if (!this.map) return;
      const world = this.screenToWorld(e.clientX, e.clientY);
      this.lastMouse = { x: e.clientX, y: e.clientY };

      // Middle click or Pan tool always pans
      if (e.button === 1 || this.activeTool === 'pan') {
        this.isDragging = true;
        this.dragMode = 'pan';
        return;
      }

      if (e.button !== 0) return;

      // Map Maker interactions (DM only)
      if (this.mapMakerActive && this.role === 'dm') {
        this._handleMapMakerDown(world);
        return;
      }

      if (this.activeTool === 'ping') {
        this.addPing(world.x, world.y, '#f59e0b');
        this.onPingBroadcast({ x: Math.round(world.x), y: Math.round(world.y) });
        return;
      }

      if (this.activeTool === 'ruler') {
        this.isDragging = true;
        this.dragMode = 'ruler';
        this.rulerStart = world;
        this.rulerEnd = world;
        return;
      }

      if ((this.activeTool === 'fog-reveal' || this.activeTool === 'fog-hide') && this.role === 'dm') {
        this.isDragging = true;
        this.dragMode = 'fog';
        this._applyFogStroke(world.x, world.y, this.activeTool === 'fog-hide' ? 'hide' : 'reveal');
        return;
      }

      // Default select tool: check token hit
      const hit = this.findTokenAt(world.x, world.y);
      if (hit && this.canControlToken(hit)) {
        this.isDragging = true;
        this.dragMode = 'token';
        this.dragToken = hit;
        this.dragOffset = { x: world.x - hit.x, y: world.y - hit.y };
        return;
      }

      // Empty space drag pans smoothly
      this.isDragging = true;
      this.dragMode = 'pan';
    });

    window.addEventListener('mousemove', (e) => {
      if (!this.map) return;
      const world = this.screenToWorld(e.clientX, e.clientY);
      this.pointerWorld = world;
      this._emitHud();

      if (!this.isDragging) return;

      if (this.dragMode === 'pan') {
        this.camera.x += e.clientX - this.lastMouse.x;
        this.camera.y += e.clientY - this.lastMouse.y;
        this.lastMouse = { x: e.clientX, y: e.clientY };
        return;
      }

      if (this.dragMode === 'token' && this.dragToken) {
        this.dragToken.x = world.x - this.dragOffset.x;
        this.dragToken.y = world.y - this.dragOffset.y;
        return;
      }

      if (this.dragMode === 'ruler') {
        this.rulerEnd = world;
        return;
      }

      if (this.dragMode === 'fog' && this.role === 'dm') {
        this._applyFogStroke(world.x, world.y, this.activeTool === 'fog-hide' ? 'hide' : 'reveal');
        return;
      }

      if (this.dragMode === 'mm-tile' && this.mapMakerActive) {
        this._paintMapMakerTile(world);
      }
    });

    window.addEventListener('mouseup', () => {
      if (!this.isDragging) return;

      if (this.dragMode === 'token' && this.dragToken) {
        const snapped = this.snapToGrid(this.dragToken.x, this.dragToken.y);
        this.dragToken.x = snapped.x;
        this.dragToken.y = snapped.y;
        this.onTokenMove(this.dragToken);
      }

      if (this.dragMode === 'fog' && this._fogDirty) {
        this._flushFogSync();
      }

      if (this.dragMode === 'mm-tile') {
        this.onMapMakerChange(this.map.map_maker_data);
      }

      this.isDragging = false;
      this.dragMode = null;
      this.dragToken = null;
    });

    this.canvas.addEventListener('dblclick', (e) => {
      if (!this.map) return;
      const world = this.screenToWorld(e.clientX, e.clientY);
      const hit = this.findTokenAt(world.x, world.y);
      if (hit && this.canControlToken(hit)) {
        this.onTokenDoubleClick(hit);
      }
    });
  }

  _handleMapMakerDown(world) {
    if (!this.map.map_maker_data) {
      this.map.map_maker_data = { tiles: [], walls: [], markers: [], bgColor: '#141820' };
    }
    const mm = this.map.map_maker_data;
    const g = this.map.grid_size || 60;

    if (this.mmTool === 'tile') {
      this.isDragging = true;
      this.dragMode = 'mm-tile';
      this._paintMapMakerTile(world);
    } else if (this.mmTool === 'wall') {
      const gx = Math.round(world.x / (g / 2)) * (g / 2);
      const gy = Math.round(world.y / (g / 2)) * (g / 2);
      if (!this.wallDraftStart) {
        this.wallDraftStart = { x: gx, y: gy };
      } else {
        mm.walls.push({
          x1: this.wallDraftStart.x,
          y1: this.wallDraftStart.y,
          x2: gx,
          y2: gy
        });
        this.wallDraftStart = null;
        this.onMapMakerChange(mm);
      }
    } else if (this.mmTool === 'marker') {
      const snapped = this.snapToGrid(world.x, world.y);
      mm.markers.push({
        x: snapped.x,
        y: snapped.y,
        icon: this.mmMarkerIcon
      });
      this.onMapMakerChange(mm);
    } else if (this.mmTool === 'erase') {
      const col = Math.floor(world.x / g);
      const row = Math.floor(world.y / g);
      mm.tiles = mm.tiles.filter((t) => !(t.col === col && t.row === row));
      mm.markers = mm.markers.filter((m) => Math.hypot(m.x - world.x, m.y - world.y) > g * 0.6);
      mm.walls = mm.walls.filter((w) => {
        const midX = (w.x1 + w.x2) / 2;
        const midY = (w.y1 + w.y2) / 2;
        return Math.hypot(midX - world.x, midY - world.y) > g * 0.75;
      });
      this.onMapMakerChange(mm);
    }
  }

  _paintMapMakerTile(world) {
    const g = this.map.grid_size || 60;
    const col = Math.floor(world.x / g);
    const row = Math.floor(world.y / g);
    const mm = this.map.map_maker_data;
    const existingIdx = mm.tiles.findIndex((t) => t.col === col && t.row === row);
    const entry = { col, row, terrain: this.mmTerrain };
    if (existingIdx >= 0) {
      mm.tiles[existingIdx] = entry;
    } else {
      mm.tiles.push(entry);
    }
  }

  _applyFogStroke(wx, wy, mode) {
    if (!this.map) return;
    if (!this.map.fog_data) {
      this.map.fog_data = { enabled: true, revealed: [] };
    }
    this.map.fog_data.enabled = true;
    const r = Number(this.fogBrushRadius) || 90;

    // Avoid redundant tightly packed strokes
    const list = this.map.fog_data.revealed;
    const last = list[list.length - 1];
    if (last && last.mode === mode && Math.hypot(last.x - wx, last.y - wy) < r * 0.25) {
      return;
    }

    list.push({ x: Math.round(wx), y: Math.round(wy), r, mode });
    if (list.length > 1200) {
      list.splice(0, list.length - 1200);
    }

    if (mode === 'hide') {
      this.fogCtx.globalCompositeOperation = 'source-over';
      this.fogCtx.fillStyle = '#05070b';
    } else {
      this.fogCtx.globalCompositeOperation = 'destination-out';
      this.fogCtx.fillStyle = 'rgba(0,0,0,1)';
    }
    this.fogCtx.beginPath();
    this.fogCtx.arc(wx, wy, r, 0, Math.PI * 2);
    this.fogCtx.fill();
    this.fogCtx.globalCompositeOperation = 'source-over';

    this._fogDirty = true;
  }

  _flushFogSync() {
    this._fogDirty = false;
    if (this.map?.fog_data) {
      this.onFogChange(this.map.fog_data);
    }
  }

  _resizeCanvas() {
    const parent = this.canvas.parentElement;
    if (!parent) return;
    const dpr = window.devicePixelRatio || 1;
    const rect = parent.getBoundingClientRect();
    this.canvas.width = Math.max(1, Math.floor(rect.width * dpr));
    this.canvas.height = Math.max(1, Math.floor(rect.height * dpr));
    this.ctx.setTransform(dpr, 0, 0, dpr, 0, 0);
  }

  _emitHud() {
    this.onHudUpdate({
      zoom: Math.round(this.camera.zoom * 100),
      scaleFt: this.map?.grid_scale_ft || 5,
      x: Math.round(this.pointerWorld.x),
      y: Math.round(this.pointerWorld.y)
    });
  }

  _startRenderLoop() {
    const render = (now) => {
      this._drawFrame(now);
      requestAnimationFrame(render);
    };
    requestAnimationFrame(render);
  }

  _drawFrame(now) {
    const ctx = this.ctx;
    const dpr = window.devicePixelRatio || 1;
    const viewW = this.canvas.width / dpr;
    const viewH = this.canvas.height / dpr;

    ctx.clearRect(0, 0, viewW, viewH);
    ctx.fillStyle = '#07090e';
    ctx.fillRect(0, 0, viewW, viewH);

    if (!this.map) return;

    const mapW = this.map.width || 2400;
    const mapH = this.map.height || 1800;
    const g = this.map.grid_size || 60;
    const mm = this.map.map_maker_data || { tiles: [], walls: [], markers: [], bgColor: '#141820' };

    ctx.save();
    ctx.translate(this.camera.x, this.camera.y);
    ctx.scale(this.camera.zoom, this.camera.zoom);

    // Layer 1: Map Base Color & Uploaded Background Image
    ctx.fillStyle = mm.bgColor || '#141820';
    ctx.fillRect(0, 0, mapW, mapH);

    if (this.bgImage) {
      ctx.drawImage(this.bgImage, 0, 0, mapW, mapH);
    }

    // Layer 2: Map Maker Terrain Tiles
    if (Array.isArray(mm.tiles)) {
      for (const tile of mm.tiles) {
        ctx.fillStyle = TERRAIN_PALETTE[tile.terrain] || '#334155';
        ctx.fillRect(tile.col * g, tile.row * g, g, g);
      }
    }

    // Layer 3: Tactical Grid (Square or Hex)
    if (this.map.grid_type === 'square') {
      this._drawSquareGrid(ctx, mapW, mapH, g, this.map.grid_color);
    } else if (this.map.grid_type === 'hex') {
      this._drawHexGrid(ctx, mapW, mapH, g, this.map.grid_color);
    }

    // Layer 4: Map Maker Walls & POI Markers
    if (Array.isArray(mm.walls)) {
      ctx.strokeStyle = '#f8fafc';
      ctx.lineWidth = 6;
      ctx.lineCap = 'round';
      for (const w of mm.walls) {
        ctx.beginPath();
        ctx.moveTo(w.x1, w.y1);
        ctx.lineTo(w.x2, w.y2);
        ctx.stroke();
      }
    }

    if (this.wallDraftStart) {
      ctx.strokeStyle = '#818cf8';
      ctx.setLineDash([8, 6]);
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.moveTo(this.wallDraftStart.x, this.wallDraftStart.y);
      ctx.lineTo(this.pointerWorld.x, this.pointerWorld.y);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    if (Array.isArray(mm.markers)) {
      ctx.font = `${Math.round(g * 0.55)}px sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      for (const m of mm.markers) {
        ctx.fillText(m.icon || '🔥', m.x, m.y);
      }
    }

    // Map border
    ctx.strokeStyle = '#334155';
    ctx.lineWidth = 3;
    ctx.strokeRect(0, 0, mapW, mapH);

    // Layer 5: Tokens (with HP Bars, Condition Rings, Labels)
    for (const token of this.tokens) {
      if (token.hidden_from_players && this.role !== 'dm') continue;
      this._drawToken(ctx, token, g);
    }

    // Layer 6: Fog of War (DM sees translucent 45% shroud; Players see opaque 100% shroud)
    if (this.map.fog_data?.enabled) {
      ctx.save();
      ctx.globalAlpha = this.role === 'dm' ? 0.45 : 1.0;
      ctx.drawImage(this.fogCanvas, 0, 0);
      ctx.restore();
    }

    // Layer 7: Measurement Ruler
    if (this.rulerStart && this.rulerEnd) {
      this._drawRuler(ctx, g, this.map.grid_scale_ft || 5);
    }

    // Layer 8: Animated Map Pings
    this.pings = this.pings.filter((p) => now - p.createdAt < p.duration);
    for (const ping of this.pings) {
      const progress = (now - ping.createdAt) / ping.duration;
      const radius = 14 + progress * 95;
      ctx.save();
      ctx.strokeStyle = ping.color;
      ctx.globalAlpha = 1 - progress;
      ctx.lineWidth = 4;
      ctx.beginPath();
      ctx.arc(ping.x, ping.y, radius, 0, Math.PI * 2);
      ctx.stroke();
      ctx.restore();
    }

    ctx.restore();
  }

  _drawSquareGrid(ctx, w, h, g, color) {
    ctx.strokeStyle = color || 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    for (let x = 0; x <= w; x += g) {
      ctx.moveTo(x, 0);
      ctx.lineTo(x, h);
    }
    for (let y = 0; y <= h; y += g) {
      ctx.moveTo(0, y);
      ctx.lineTo(w, y);
    }
    ctx.stroke();
  }

  _drawHexGrid(ctx, w, h, g, color) {
    const r = g * 0.58;
    const hexW = Math.sqrt(3) * r;
    const hexH = 1.5 * r;
    ctx.strokeStyle = color || 'rgba(255,255,255,0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();

    for (let row = 0; row * hexH <= h + r; row++) {
      const cy = row * hexH;
      const offsetX = row % 2 !== 0 ? hexW / 2 : 0;
      for (let col = 0; col * hexW <= w + hexW; col++) {
        const cx = col * hexW + offsetX;
        for (let i = 0; i < 6; i++) {
          const angle = (Math.PI / 180) * (60 * i - 30);
          const vx = cx + r * Math.cos(angle);
          const vy = cy + r * Math.sin(angle);
          if (i === 0) ctx.moveTo(vx, vy);
          else ctx.lineTo(vx, vy);
        }
        ctx.closePath();
      }
    }
    ctx.stroke();
  }

  _drawToken(ctx, token, g) {
    const radius = ((token.size_cells || 1) * g) * 0.44;
    const { x, y } = token;

    ctx.save();

    // Condition aura ring
    if (Array.isArray(token.conditions) && token.conditions.length > 0) {
      ctx.strokeStyle = '#a855f7';
      ctx.lineWidth = 5;
      ctx.setLineDash([6, 4]);
      ctx.beginPath();
      ctx.arc(x, y, radius + 5, 0, Math.PI * 2);
      ctx.stroke();
      ctx.setLineDash([]);
    }

    // Token body / portrait
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.closePath();
    ctx.fillStyle = token.color || '#d97706';
    ctx.fill();

    const img = token.avatar_url ? this.tokenImages.get(token.avatar_url) : null;
    if (img && img.complete && img.naturalWidth > 0) {
      ctx.save();
      ctx.clip();
      ctx.drawImage(img, x - radius, y - radius, radius * 2, radius * 2);
      ctx.restore();
    } else {
      ctx.fillStyle = '#ffffff';
      ctx.font = `bold ${Math.max(12, Math.round(radius * 0.72))}px Inter, sans-serif`;
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      const initials = (token.name || '?').slice(0, 2).toUpperCase();
      ctx.fillText(initials, x, y);
    }

    // Outer border ring
    ctx.strokeStyle = this.canControlToken(token) ? '#fbbf24' : '#e2e8f0';
    ctx.lineWidth = this.canControlToken(token) ? 3.5 : 2.5;
    ctx.beginPath();
    ctx.arc(x, y, radius, 0, Math.PI * 2);
    ctx.stroke();

    // HP Bar above token
    const hpMax = Math.max(1, Number(token.hp_max) || 1);
    const hpCur = Math.max(0, Math.min(hpMax, Number(token.hp_current) || 0));
    const hpRatio = hpCur / hpMax;
    const barW = Math.max(42, radius * 1.9);
    const barH = 6;
    const barX = x - barW / 2;
    const barY = y - radius - 12;

    ctx.fillStyle = 'rgba(0,0,0,0.75)';
    ctx.fillRect(barX - 1, barY - 1, barW + 2, barH + 2);
    ctx.fillStyle = hpRatio > 0.5 ? '#10b981' : hpRatio > 0.25 ? '#f59e0b' : '#ef4444';
    ctx.fillRect(barX, barY, barW * hpRatio, barH);

    // Nameplate pill below token
    const label = token.name || 'Token';
    ctx.font = '600 12px Inter, sans-serif';
    const textW = ctx.measureText(label).width;
    const pillW = textW + 12;
    const pillH = 18;
    const pillY = y + radius + 5;

    ctx.fillStyle = 'rgba(11, 14, 20, 0.85)';
    ctx.fillRect(x - pillW / 2, pillY, pillW, pillH);
    ctx.fillStyle = '#f8fafc';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, x, pillY + pillH / 2);

    ctx.restore();
  }

  _drawRuler(ctx, g, scaleFt) {
    const { x: x1, y: y1 } = this.rulerStart;
    const { x: x2, y: y2 } = this.rulerEnd;
    const distPx = Math.hypot(x2 - x1, y2 - y1);
    const feet = Math.round((distPx / g) * scaleFt);

    ctx.save();
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 3;
    ctx.setLineDash([8, 5]);
    ctx.beginPath();
    ctx.moveTo(x1, y1);
    ctx.lineTo(x2, y2);
    ctx.stroke();
    ctx.setLineDash([]);

    const midX = (x1 + x2) / 2;
    const midY = (y1 + y2) / 2;
    const label = `${feet} ft`;
    ctx.font = 'bold 14px JetBrains Mono, monospace';
    const w = ctx.measureText(label).width + 14;
    ctx.fillStyle = '#0f172a';
    ctx.fillRect(midX - w / 2, midY - 13, w, 24);
    ctx.strokeStyle = '#38bdf8';
    ctx.lineWidth = 1.5;
    ctx.strokeRect(midX - w / 2, midY - 13, w, 24);
    ctx.fillStyle = '#38bdf8';
    ctx.textAlign = 'center';
    ctx.textBaseline = 'middle';
    ctx.fillText(label, midX, midY - 1);
    ctx.restore();
  }
}
