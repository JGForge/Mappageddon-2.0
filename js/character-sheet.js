import { supabase } from './config.js';

const ABILITIES = [
  { key: 'str', label: 'Strength' },
  { key: 'dex', label: 'Dexterity' },
  { key: 'con', label: 'Constitution' },
  { key: 'int', label: 'Intelligence' },
  { key: 'wis', label: 'Wisdom' },
  { key: 'cha', label: 'Charisma' }
];

const SKILLS = [
  { key: 'acrobatics', label: 'Acrobatics', ability: 'dex' },
  { key: 'animal_handling', label: 'Animal Handling', ability: 'wis' },
  { key: 'arcana', label: 'Arcana', ability: 'int' },
  { key: 'athletics', label: 'Athletics', ability: 'str' },
  { key: 'deception', label: 'Deception', ability: 'cha' },
  { key: 'history', label: 'History', ability: 'int' },
  { key: 'insight', label: 'Insight', ability: 'wis' },
  { key: 'intimidation', label: 'Intimidation', ability: 'cha' },
  { key: 'investigation', label: 'Investigation', ability: 'int' },
  { key: 'medicine', label: 'Medicine', ability: 'wis' },
  { key: 'nature', label: 'Nature', ability: 'int' },
  { key: 'perception', label: 'Perception', ability: 'wis' },
  { key: 'performance', label: 'Performance', ability: 'cha' },
  { key: 'persuasion', label: 'Persuasion', ability: 'cha' },
  { key: 'religion', label: 'Religion', ability: 'int' },
  { key: 'sleight_of_hand', label: 'Sleight of Hand', ability: 'dex' },
  { key: 'stealth', label: 'Stealth', ability: 'dex' },
  { key: 'survival', label: 'Survival', ability: 'wis' }
];

export function createDefaultSheet(name = 'New Adventurer') {
  return {
    name,
    classLevel: 'Fighter 1',
    race: 'Human',
    background: 'Soldier',
    level: 1,
    ac: 16,
    speed: 30,
    hpCurrent: 12,
    hpMax: 12,
    tempHp: 0,
    abilities: { str: 16, dex: 14, con: 14, int: 10, wis: 12, cha: 10 },
    saveProfs: { str: true, dex: false, con: true, int: false, wis: false, cha: false },
    skillProfs: { athletics: true, intimidation: true, perception: true },
    attacks: [
      { name: 'Longsword', bonus: '+5', damage: '1d8+3' },
      { name: 'Longbow', bonus: '+4', damage: '1d8+2' }
    ],
    inventory: 'Chain mail, shield, explorer pack, 15 gp',
    spellSlots: {
      1: { used: 0, max: 0 },
      2: { used: 0, max: 0 },
      3: { used: 0, max: 0 },
      4: { used: 0, max: 0 },
      5: { used: 0, max: 0 },
      6: { used: 0, max: 0 },
      7: { used: 0, max: 0 },
      8: { used: 0, max: 0 },
      9: { used: 0, max: 0 }
    },
    notes: ''
  };
}

export function calcAbilityMod(score) {
  return Math.floor((Number(score || 10) - 10) / 2);
}

export function calcProfBonus(level) {
  const lvl = Math.max(1, Math.min(20, Number(level) || 1));
  return Math.floor((lvl - 1) / 4) + 2;
}

export function formatSigned(num) {
  return num >= 0 ? `+${num}` : `${num}`;
}

export class CharacterSheetController {
  constructor({ onTriggerRoll, onToast }) {
    this.onTriggerRoll = onTriggerRoll || (() => {});
    this.onToast = onToast || (() => {});
    this.campaignId = null;
    this.userId = null;
    this.recordId = null;
    this.sheet = createDefaultSheet();

    this.modalEl = document.getElementById('modal-character-sheet');
    this.containerEl = document.getElementById('character-sheet-container');
    this.statusEl = document.getElementById('sheet-save-status');

    document.getElementById('btn-toggle-sheet-modal')?.addEventListener('click', () => this.open());
    document.getElementById('btn-close-sheet')?.addEventListener('click', () => this.close());
    document.getElementById('btn-save-sheet')?.addEventListener('click', () => this.save());
  }

  async loadForCampaign(campaignId, userId, defaultName) {
    this.campaignId = campaignId;
    this.userId = userId;
    this.recordId = null;

    const { data, error } = await supabase
      .from('characters')
      .select('*')
      .eq('campaign_id', campaignId)
      .eq('user_id', userId)
      .maybeSingle();

    if (error) {
      console.error('Character load error:', error);
    }

    if (data) {
      this.recordId = data.id;
      this.sheet = { ...createDefaultSheet(data.name), ...(data.sheet_data || {}), name: data.name };
    } else {
      this.sheet = createDefaultSheet(defaultName || 'Adventurer');
    }

    this.render();
  }

  open() {
    this.render();
    this.modalEl?.classList.remove('hidden');
  }

  close() {
    this.modalEl?.classList.add('hidden');
  }

  async save() {
    if (!this.campaignId || !this.userId) return;
    if (this.statusEl) this.statusEl.textContent = 'Saving...';

    const payload = {
      campaign_id: this.campaignId,
      user_id: this.userId,
      name: this.sheet.name || 'Unnamed Hero',
      sheet_data: this.sheet,
      updated_at: new Date().toISOString()
    };

    const { data, error } = await supabase
      .from('characters')
      .upsert(payload, { onConflict: 'campaign_id,user_id' })
      .select()
      .single();

    if (error) {
      if (this.statusEl) this.statusEl.textContent = 'Error';
      this.onToast(`Sheet save failed: ${error.message}`);
      return;
    }

    this.recordId = data.id;
    if (this.statusEl) this.statusEl.textContent = 'Synced ✓';
    this.onToast('Character sheet saved.');
  }

  render() {
    if (!this.containerEl) return;
    const s = this.sheet;
    const prof = calcProfBonus(s.level);
    const dexMod = calcAbilityMod(s.abilities.dex);
    const wisMod = calcAbilityMod(s.abilities.wis);
    const passivePerception = 10 + wisMod + (s.skillProfs.perception ? prof : 0);

    this.containerEl.innerHTML = `
      <div class="sheet-header-grid">
        <label>
          <span class="muted-sm">Character Name</span>
          <input type="text" data-field="name" value="${this._esc(s.name)}" />
        </label>
        <label>
          <span class="muted-sm">Class &amp; Subclass</span>
          <input type="text" data-field="classLevel" value="${this._esc(s.classLevel)}" />
        </label>
        <label>
          <span class="muted-sm">Species / Race</span>
          <input type="text" data-field="race" value="${this._esc(s.race)}" />
        </label>
        <label>
          <span class="muted-sm">Level (1–20)</span>
          <input type="number" min="1" max="20" data-field="level" value="${Number(s.level) || 1}" />
        </label>
      </div>

      <div class="sheet-combat-strip">
        <div class="stat-tile">
          <div class="stat-tile-label">Armor Class</div>
          <input type="number" data-field="ac" value="${Number(s.ac) || 10}" style="text-align:center;font-weight:700;" />
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">Initiative</div>
          <button type="button" class="ability-roll-trigger" data-roll-label="Initiative" data-roll-expr="1d20${formatSigned(dexMod)}">
            ${formatSigned(dexMod)} 🎲
          </button>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">Proficiency</div>
          <div class="stat-tile-val">${formatSigned(prof)}</div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">Current / Max HP</div>
          <div style="display:flex;gap:4px;">
            <input type="number" data-field="hpCurrent" value="${Number(s.hpCurrent) || 0}" style="text-align:center;" />
            <input type="number" data-field="hpMax" value="${Number(s.hpMax) || 1}" style="text-align:center;" />
          </div>
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">Temp HP</div>
          <input type="number" data-field="tempHp" value="${Number(s.tempHp) || 0}" style="text-align:center;" />
        </div>
        <div class="stat-tile">
          <div class="stat-tile-label">Passive Perc.</div>
          <div class="stat-tile-val">${passivePerception}</div>
        </div>
      </div>

      <div class="sheet-main-columns">
        <!-- Abilities -->
        <div class="abilities-col">
          ${ABILITIES.map((ab) => {
            const score = Number(s.abilities[ab.key]) || 10;
            const mod = calcAbilityMod(score);
            return `
              <div class="ability-card">
                <button type="button" class="ability-roll-trigger" data-roll-label="${ab.label} Check" data-roll-expr="1d20${formatSigned(mod)}">
                  ${ab.key.toUpperCase()} 🎲
                </button>
                <div class="ability-mod">${formatSigned(mod)}</div>
                <input type="number" class="ability-score-input" data-ability="${ab.key}" value="${score}" min="1" max="30" />
              </div>
            `;
          }).join('')}
        </div>

        <!-- Saving Throws & Skills -->
        <div>
          <div class="sheet-box">
            <h4>Saving Throws</h4>
            ${ABILITIES.map((ab) => {
              const mod = calcAbilityMod(s.abilities[ab.key]);
              const isProf = Boolean(s.saveProfs[ab.key]);
              const total = mod + (isProf ? prof : 0);
              return `
                <div class="skill-row">
                  <div class="skill-left">
                    <input type="checkbox" data-save-prof="${ab.key}" ${isProf ? 'checked' : ''} />
                    <button type="button" class="roll-link" data-roll-label="${ab.label} Save" data-roll-expr="1d20${formatSigned(total)}">
                      ${ab.label}
                    </button>
                  </div>
                  <span class="skill-bonus">${formatSigned(total)}</span>
                </div>
              `;
            }).join('')}
          </div>

          <div class="sheet-box">
            <h4>Skills (18)</h4>
            ${SKILLS.map((sk) => {
              const mod = calcAbilityMod(s.abilities[sk.ability]);
              const isProf = Boolean(s.skillProfs[sk.key]);
              const total = mod + (isProf ? prof : 0);
              return `
                <div class="skill-row">
                  <div class="skill-left">
                    <input type="checkbox" data-skill-prof="${sk.key}" ${isProf ? 'checked' : ''} />
                    <button type="button" class="roll-link" data-roll-label="${sk.label}" data-roll-expr="1d20${formatSigned(total)}">
                      ${sk.label} <span class="muted-sm">(${sk.ability.toUpperCase()})</span>
                    </button>
                  </div>
                  <span class="skill-bonus">${formatSigned(total)}</span>
                </div>
              `;
            }).join('')}
          </div>
        </div>

        <!-- Attacks, Spell Slots & Equipment -->
        <div>
          <div class="sheet-box">
            <div style="display:flex;justify-content:space-between;align-items:center;margin-bottom:0.5rem;">
              <h4 style="margin:0;">Weapons &amp; Attacks</h4>
              <button type="button" id="btn-add-attack" class="btn btn-xs btn-secondary">+ Add Attack</button>
            </div>
            <div id="sheet-attacks-list">
              ${(s.attacks || []).map((atk, idx) => `
                <div class="attack-row">
                  <input type="text" data-atk-idx="${idx}" data-atk-key="name" value="${this._esc(atk.name)}" placeholder="Weapon" />
                  <input type="text" data-atk-idx="${idx}" data-atk-key="bonus" value="${this._esc(atk.bonus)}" placeholder="+5" />
                  <input type="text" data-atk-idx="${idx}" data-atk-key="damage" value="${this._esc(atk.damage)}" placeholder="1d8+3" />
                  <button type="button" class="btn btn-xs btn-primary" data-roll-label="${this._esc(atk.name)} Attack" data-roll-expr="1d20${this._normalizeBonus(atk.bonus)}">Hit</button>
                  <button type="button" class="btn btn-xs btn-accent" data-roll-label="${this._esc(atk.name)} Damage" data-roll-expr="${this._esc(atk.damage || '1d6')}">Dmg</button>
                </div>
              `).join('')}
            </div>
          </div>

          <div class="sheet-box">
            <h4>Spell Slots (Levels 1–9)</h4>
            <div class="spell-slots-grid">
              ${[1, 2, 3, 4, 5, 6, 7, 8, 9].map((lvl) => {
                const slot = s.spellSlots?.[lvl] || { used: 0, max: 0 };
                return `
                  <div class="slot-cell">
                    <strong>Level ${lvl}</strong>
                    <div class="slot-inputs">
                      <input type="number" min="0" max="9" data-slot-lvl="${lvl}" data-slot-key="used" value="${slot.used}" title="Used" />
                      <span>/</span>
                      <input type="number" min="0" max="9" data-slot-lvl="${lvl}" data-slot-key="max" value="${slot.max}" title="Max" />
                    </div>
                  </div>
                `;
              }).join('')}
            </div>
          </div>

          <div class="sheet-box">
            <h4>Equipment &amp; Inventory</h4>
            <textarea rows="3" data-field="inventory">${this._esc(s.inventory)}</textarea>
          </div>

          <div class="sheet-box">
            <h4>Features &amp; Notes</h4>
            <textarea rows="3" data-field="notes">${this._esc(s.notes)}</textarea>
          </div>
        </div>
      </div>
    `;

    this._bindSheetEvents();
  }

  _bindSheetEvents() {
    const root = this.containerEl;
    if (!root) return;

    root.querySelectorAll('[data-field]').forEach((el) => {
      el.addEventListener('input', (e) => {
        const field = e.target.dataset.field;
        const val = e.target.type === 'number' ? Number(e.target.value) : e.target.value;
        this.sheet[field] = val;
        if (field === 'level') this.render();
      });
    });

    root.querySelectorAll('[data-ability]').forEach((el) => {
      el.addEventListener('change', (e) => {
        this.sheet.abilities[e.target.dataset.ability] = Number(e.target.value) || 10;
        this.render();
      });
    });

    root.querySelectorAll('[data-save-prof]').forEach((el) => {
      el.addEventListener('change', (e) => {
        this.sheet.saveProfs[e.target.dataset.saveProf] = e.target.checked;
        this.render();
      });
    });

    root.querySelectorAll('[data-skill-prof]').forEach((el) => {
      el.addEventListener('change', (e) => {
        this.sheet.skillProfs[e.target.dataset.skillProf] = e.target.checked;
        this.render();
      });
    });

    root.querySelectorAll('[data-atk-idx]').forEach((el) => {
      el.addEventListener('input', (e) => {
        const idx = Number(e.target.dataset.atkIdx);
        const key = e.target.dataset.atkKey;
        if (this.sheet.attacks[idx]) {
          this.sheet.attacks[idx][key] = e.target.value;
        }
      });
    });

    root.querySelector('#btn-add-attack')?.addEventListener('click', () => {
      this.sheet.attacks.push({ name: 'Dagger', bonus: '+4', damage: '1d4+2' });
      this.render();
    });

    root.querySelectorAll('[data-slot-lvl]').forEach((el) => {
      el.addEventListener('change', (e) => {
        const lvl = e.target.dataset.slotLvl;
        const key = e.target.dataset.slotKey;
        if (!this.sheet.spellSlots[lvl]) this.sheet.spellSlots[lvl] = { used: 0, max: 0 };
        this.sheet.spellSlots[lvl][key] = Number(e.target.value) || 0;
      });
    });

    root.querySelectorAll('[data-roll-expr]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const label = `${this.sheet.name}: ${btn.dataset.rollLabel}`;
        const expr = btn.dataset.rollExpr;
        this.onTriggerRoll(expr, label);
      });
    });
  }

  _normalizeBonus(bonus) {
    const clean = String(bonus || '+0').trim();
    if (clean.startsWith('+') || clean.startsWith('-')) return clean;
    const num = Number(clean);
    return Number.isNaN(num) ? '+0' : formatSigned(num);
  }

  _esc(str) {
    return String(str ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }
}
