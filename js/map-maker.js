import { supabase } from './config.js';

export class MapMakerController {
  constructor({ canvasEngine, onToast }) {
    this.engine = canvasEngine;
    this.onToast = onToast || (() => {});
    this.isOpen = false;

    this.dockEl = document.getElementById('map-maker-dock');
    this.toggleBtn = document.getElementById('btn-toggle-mapmaker');
    this.terrainSelect = document.getElementById('mm-terrain-type');
    this.markerSelect = document.getElementById('mm-marker-icon');
    this.bgColorInput = document.getElementById('mm-bg-color');
    this.clearBtn = document.getElementById('btn-mm-clear');
    this.saveBtn = document.getElementById('btn-mm-save');

    this._bindUI();
  }

  _bindUI() {
    this.toggleBtn?.addEventListener('click', () => {
      this.setOpen(!this.isOpen);
    });

    document.querySelectorAll('.mm-tool-btn').forEach((btn) => {
      btn.addEventListener('click', () => {
        document.querySelectorAll('.mm-tool-btn').forEach((b) => b.classList.remove('active'));
        btn.classList.add('active');
        this.engine.mmTool = btn.dataset.mmTool;
      });
    });

    this.terrainSelect?.addEventListener('change', (e) => {
      this.engine.mmTerrain = e.target.value;
    });

    this.markerSelect?.addEventListener('change', (e) => {
      this.engine.mmMarkerIcon = e.target.value;
    });

    this.bgColorInput?.addEventListener('input', (e) => {
      if (!this.engine.map) return;
      if (!this.engine.map.map_maker_data) {
        this.engine.map.map_maker_data = { tiles: [], walls: [], markers: [], bgColor: '#141820' };
      }
      this.engine.map.map_maker_data.bgColor = e.target.value;
    });

    this.clearBtn?.addEventListener('click', async () => {
      if (!this.engine.map) return;
      this.engine.map.map_maker_data = {
        tiles: [],
        walls: [],
        markers: [],
        bgColor: this.bgColorInput?.value || '#141820'
      };
      await this.saveCurrentMap();
    });

    this.saveBtn?.addEventListener('click', async () => {
      await this.saveCurrentMap();
    });
  }

  setOpen(open) {
    this.isOpen = open;
    this.engine.setMapMakerMode(open);
    if (open) {
      this.dockEl?.classList.remove('hidden');
      this.toggleBtn?.classList.add('active');
      if (this.engine.map?.map_maker_data?.bgColor && this.bgColorInput) {
        this.bgColorInput.value = this.engine.map.map_maker_data.bgColor;
      }
    } else {
      this.dockEl?.classList.add('hidden');
      this.toggleBtn?.classList.remove('active');
    }
  }

  async saveCurrentMap() {
    const map = this.engine.map;
    if (!map) return;

    const payload = {
      map_maker_data: map.map_maker_data || { tiles: [], walls: [], markers: [], bgColor: '#141820' },
      updated_at: new Date().toISOString()
    };

    const { error } = await supabase
      .from('maps')
      .update(payload)
      .eq('id', map.id);

    if (error) {
      this.onToast(`Map save error: ${error.message}`);
      return;
    }

    this.onToast(`Saved "${map.name}" layout to campaign.`);
  }
}
