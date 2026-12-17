/* Appearance, colour, layout, and collection-palette controls for Settings. */

import {
  state,
  api,
  openConfirm,
  showToast,
  normalizeAppSettings,
  applyAppPreferences,
  markSettingsWrite,
  SHELF_DEFAULTS,
  COLOR_PRESETS,
} from './core.js';
import { esc, icon, safeColor, readableInk } from './utils.js';
import { refreshAfterWrite } from './views.js';
import { labelFontById } from './fonts.js';

let lastAppearance = null;

function colorField({ id, label, value, help = '' }) {
  return `<div class="appearance-color-row">
    <div><span class="field-label">${esc(label)}</span>${help ? `<p class="field-help">${esc(help)}</p>` : ''}</div>
    <div class="color-custom">
      <label class="color-picker" for="${id}-picker"><input id="${id}-picker" type="color" value="${esc(value)}" aria-label="${esc(label)}" /><span>Choose</span></label>
      <label class="color-hex" for="${id}-hex"><span class="sr-only">${esc(label)} hex value</span><input id="${id}-hex" type="text" maxlength="7" value="${esc(value)}" autocomplete="off" spellcheck="false" /></label>
      <button type="button" class="link-btn link-btn--muted" data-reset-color="${id}">Reset</button>
    </div>
  </div>`;
}

const SEASONAL_OPTIONS = [
  ['off', 'Off'],
  ['falling', 'Gentle falling snow'],
  ['caps', 'Snow piled on buttons'],
  ['both', 'Both effects'],
];

const SEASONAL_LABELS = Object.fromEntries(SEASONAL_OPTIONS);
const BUTTON_STYLE_LABELS = { current: 'Current style', experimental: 'Experimental style' };

function seasonalFlakesMarkup() {
  return Array.from({ length: 10 }, (_, index) => `<span class="seasonal-preview-flake" style="--pf-x:${(index * 37 + 9) % 100}%;--pf-y:${8 + ((index * 29) % 78)}%;--pf-d:${4 + ((index * 3) % 5)}s;--pf-delay:-${(index * 0.7).toFixed(1)}s;--pf-s:${3 + (index % 3)}px"></span>`).join('');
}

function seasonalSettingsMarkup(current) {
  return `<div class="settings-subsection" id="settings-seasonal">
    <div class="settings-subhead"><h4>Seasonal effect <span class="exp-tag">Experimental</span></h4><span class="fine">On by default</span></div>
    <p class="field-help">Gentle falling snow is on by default. Preview another winter touch before applying it. Snowflakes are small and translucent, never block clicks, and stay out of the way of text. "Snow piled on buttons" rests a soft, lumpy cap along the top edge of selected buttons. Your chosen snow still falls when Windows reduced motion is on; the in-app Reduce motion setting turns it off. You can turn it off at any time.</p>
    <div class="seasonal-options" role="radiogroup" aria-label="Seasonal effect">
      ${SEASONAL_OPTIONS.map(([value, label]) => `<label class="seasonal-option${current.seasonalEffect === value ? ' is-active' : ''}"><input type="radio" name="settings-seasonal" value="${value}" ${current.seasonalEffect === value ? 'checked' : ''} /><span>${esc(label)}</span></label>`).join('')}
    </div>
    <div class="seasonal-preview-box" id="seasonal-preview" data-preview-effect="${esc(current.seasonalEffect)}" aria-label="Seasonal effect preview">
      <div class="seasonal-preview-sky" aria-hidden="true">${seasonalFlakesMarkup()}</div>
      <div class="seasonal-preview-samples">
        <span class="btn btn-accent btn-small seasonal-demo-btn">Capture</span>
        <span class="btn btn-outline btn-small seasonal-demo-btn">Open shelf</span>
        <span class="btn btn-quiet btn-small seasonal-demo-btn">Later</span>
      </div>
      <span class="seasonal-preview-caption" id="seasonal-preview-caption">Preview only · not applied</span>
    </div>
    <div class="appearance-effect-actions">
      <button type="button" class="btn btn-accent btn-small" id="settings-seasonal-apply">Apply seasonal effect</button>
      <button type="button" class="btn btn-quiet btn-small" id="settings-seasonal-off">Turn off</button>
      <span class="fine" id="settings-seasonal-status" role="status"></span>
    </div>
  </div>`;
}

function buttonStyleMarkup(current) {
  return `<div class="settings-subsection" id="settings-button-style">
    <div class="settings-subhead"><h4>Button style <span class="exp-tag">Experimental</span></h4><span class="fine">Current style stays until you opt in</span></div>
    <p class="field-help">Compare the current style with a more expressive treatment: a filled accent for the active page and primary action, quiet dark outlined secondary buttons, slightly rounded corners, a small hover lift, and a short pressed state. Keyboard focus stays visible and reduced motion turns off the lift.</p>
    <div class="button-style-options" role="radiogroup" aria-label="Button style preview">
      ${['current', 'experimental']
        .map((value) => {
          const active = current.buttonStyle === value ? ' is-active' : '';
          return `<label class="button-style-option${active}" data-button-style-option="${value}">
            <span class="button-style-option-head"><input type="radio" name="settings-button-style" value="${value}" ${current.buttonStyle === value ? 'checked' : ''} /><span><b>${esc(BUTTON_STYLE_LABELS[value])}</b><small>${value === 'current' ? 'Quiet, flat, and understated.' : 'Filled active page, outlined secondary actions, slight depth.'}</small></span></span>
            <span class="bs-preview" data-preview-button-style="${value}">
              <span class="bs-preview-nav"><i class="bs-demo-active">Home</i><i>Library</i><i>Inbox</i></span>
              <span class="bs-preview-actions">
                <span class="btn btn-accent btn-small">Capture <kbd>C</kbd></span>
                <span class="btn btn-outline btn-small">Open shelf</span>
                <span class="btn btn-quiet btn-small">Later</span>
              </span>
            </span>
          </label>`;
        })
        .join('')}
    </div>
    <div class="appearance-effect-actions">
      <button type="button" class="btn btn-accent btn-small" id="settings-button-style-apply">Apply button style</button>
      <button type="button" class="btn btn-quiet btn-small" id="settings-button-style-current">Use current style</button>
      <span class="fine" id="settings-button-style-status" role="status"></span>
    </div>
  </div>`;
}

export function appearanceSettingsMarkup(settings) {
  const current = normalizeAppSettings(settings);
  const collections = state.library.collections || [];
  return `<section class="settings-section" id="settings-appearance" aria-labelledby="settings-appearance-title">
    <div class="settings-section-head"><div><p class="eyebrow">02 <span class="eyebrow-slash">/</span> Appearance &amp; colour</p><h3 id="settings-appearance-title">Accent, backgrounds, and palettes</h3></div><button type="button" class="btn btn-quiet btn-small" id="settings-appearance-undo" disabled>Undo last appearance change</button></div>
    <p class="settings-lede">The main canvas stays #000505. These controls change the accent and the fallback colour for captures without a photo; they do not recolour the whole app.</p>
    <div class="appearance-preview" aria-label="Appearance preview">
      <span class="appearance-preview-card" style="--preview-bg:${esc(current.captureBg)};--preview-ink:${esc(readableInk(current.captureBg))}"><b>Capture without a photo</b><span>Theme background</span></span>
      <span class="appearance-preview-accent" style="--preview-accent:${esc(current.accent)}">Accent action</span>
    </div>
    ${colorField({ id: 'settings-accent', label: 'Accent colour', value: current.accent, help: 'Used for primary actions, selection, and focus rings.' })}
    ${colorField({ id: 'settings-capture-bg', label: 'Default capture background', value: current.captureBg, help: 'Used when a capture has no photo and no colour of its own.' })}
    <div class="appearance-presets">
      <div class="settings-subhead"><h4>Saved colour presets</h4><button type="button" class="link-btn" id="settings-add-preset">Add current background</button></div>
      <div class="color-presets">${current.colorPresets.map((hex) => `<span class="color-preset-wrap"><button type="button" class="color-preset" data-use-preset="${esc(hex)}" style="--swatch:${esc(hex)}" aria-label="Use ${esc(hex)}"></button><button type="button" class="preset-remove" data-remove-preset="${esc(hex)}" aria-label="Remove ${esc(hex)}">×</button></span>`).join('')}</div>
    </div>
    <div class="settings-subsection">
      <div class="settings-subhead"><h4>Collection palettes</h4><span class="fine">Used for collection headers, tags, and captures without photos</span></div>
      ${collections.length ? `<div class="collection-palette-list">${collections.map((collection) => `<div class="collection-palette-row" data-collection-palette="${esc(collection.id)}"><span class="collection-palette-name"><i style="background:${esc(safeColor(collection.color))}"></i>${esc(collection.name)}</span><label class="color-picker"><input type="color" value="${esc(safeColor(collection.color))}" data-collection-color="${esc(collection.id)}" aria-label="Colour for ${esc(collection.name)}" /><span>Colour</span></label><button type="button" class="link-btn link-btn--muted" data-reset-collection="${esc(collection.id)}">Reset</button></div>`).join('')}</div>` : '<p class="field-help">No collections yet.</p>'}
    </div>
    ${seasonalSettingsMarkup(current)}
    ${buttonStyleMarkup(current)}
    <div class="appearance-reset-row"><button type="button" class="btn btn-outline btn-small" id="settings-reset-appearance">Reset all appearance settings</button><span class="fine">Shows a preview before applying.</span></div>
  </section>

  <section class="settings-section" id="settings-layout" aria-labelledby="settings-layout-title">
    <div class="settings-section-head"><div><p class="eyebrow">05 <span class="eyebrow-slash">/</span> Shelf &amp; card layout</p><h3 id="settings-layout-title">Density and image fit</h3></div><button type="button" class="btn btn-quiet btn-small" id="settings-reset-layout">Reset layout</button></div>
    <div class="layout-choices">
      <fieldset class="layout-group"><legend class="field-label">Card density</legend><label class="layout-option"><input type="radio" name="settings-density" value="comfortable" ${current.cardDensity === 'comfortable' ? 'checked' : ''} /><span><b>Comfortable</b><small>Larger cards and more breathing room.</small></span></label><label class="layout-option"><input type="radio" name="settings-density" value="compact" ${current.cardDensity === 'compact' ? 'checked' : ''} /><span><b>Compact</b><small>More cards visible at once.</small></span></label></fieldset>
      <fieldset class="layout-group"><legend class="field-label">Image fit</legend><label class="layout-option"><input type="radio" name="settings-image-fit" value="cover" ${current.imageFit === 'cover' ? 'checked' : ''} /><span><b>Fill the card</b><small>Cropped to cover the card.</small></span></label><label class="layout-option"><input type="radio" name="settings-image-fit" value="contain" ${current.imageFit === 'contain' ? 'checked' : ''} /><span><b>Show the whole image</b><small>Adds a dark border around the image.</small></span></label></fieldset>
    </div>
    <div class="layout-preview" aria-label="Layout preview"><span class="layout-preview-card"></span><span class="layout-preview-card"></span><span class="layout-preview-card"></span></div>
  </section>`;
}

function remember(current) {
  lastAppearance = {
    accent: current.accent,
    captureBg: current.captureBg,
    cardDensity: current.cardDensity,
    imageFit: current.imageFit,
    labelFont: current.labelFont,
    colorPresets: [...current.colorPresets],
    seasonalEffect: current.seasonalEffect,
    buttonStyle: current.buttonStyle,
  };
}

function normalizeHex(value) {
  let hex = String(value || '').trim().toLowerCase();
  if (hex && !hex.startsWith('#')) hex = `#${hex}`;
  return /^#[0-9a-f]{6}$/.test(hex) ? hex : '';
}

export function bindAppearanceSettings(layer, signal, active) {
  const undoButton = layer.querySelector('#settings-appearance-undo');
  const syncUndo = () => {
    if (undoButton) undoButton.disabled = !lastAppearance;
  };
  syncUndo();
  let seasonalPreview = normalizeAppSettings(state.library.settings).seasonalEffect;
  let buttonStylePreview = normalizeAppSettings(state.library.settings).buttonStyle;

  const updateEffectPreviews = () => {
    const current = normalizeAppSettings(state.library.settings);
    layer.querySelectorAll('input[name="settings-seasonal"]').forEach((input) => {
      input.checked = input.value === seasonalPreview;
      input.closest('.seasonal-option')?.classList.toggle('is-active', input.checked);
    });
    const seasonalBox = layer.querySelector('#seasonal-preview');
    if (seasonalBox) seasonalBox.dataset.previewEffect = seasonalPreview;
    const seasonalCaption = layer.querySelector('#seasonal-preview-caption');
    if (seasonalCaption) {
      seasonalCaption.textContent =
        seasonalPreview === current.seasonalEffect
          ? `Showing the applied effect: ${SEASONAL_LABELS[seasonalPreview]}`
          : `Preview only: ${SEASONAL_LABELS[seasonalPreview]} · not applied yet`;
    }
    const seasonalStatus = layer.querySelector('#settings-seasonal-status');
    if (seasonalStatus) seasonalStatus.textContent = `Currently: ${SEASONAL_LABELS[current.seasonalEffect]}`;
    const seasonalApply = layer.querySelector('#settings-seasonal-apply');
    if (seasonalApply) seasonalApply.disabled = seasonalPreview === current.seasonalEffect;
    const seasonalOff = layer.querySelector('#settings-seasonal-off');
    if (seasonalOff) seasonalOff.disabled = current.seasonalEffect === 'off' && seasonalPreview === 'off';

    layer.querySelectorAll('input[name="settings-button-style"]').forEach((input) => {
      input.checked = input.value === buttonStylePreview;
      input.closest('.button-style-option')?.classList.toggle('is-active', input.checked);
    });
    const buttonStatus = layer.querySelector('#settings-button-style-status');
    if (buttonStatus) {
      buttonStatus.textContent = `Currently: ${BUTTON_STYLE_LABELS[current.buttonStyle]}${buttonStylePreview !== current.buttonStyle ? ` · previewing ${BUTTON_STYLE_LABELS[buttonStylePreview]}` : ''}`;
    }
    const buttonApply = layer.querySelector('#settings-button-style-apply');
    if (buttonApply) buttonApply.disabled = buttonStylePreview === current.buttonStyle;
    const buttonCurrent = layer.querySelector('#settings-button-style-current');
    if (buttonCurrent) buttonCurrent.disabled = current.buttonStyle === 'current' && buttonStylePreview === 'current';
  };

  const syncAppearanceControls = () => {
    const current = normalizeAppSettings(state.library.settings);
    seasonalPreview = current.seasonalEffect;
    buttonStylePreview = current.buttonStyle;
    const setColor = (id, value) => {
      const picker = layer.querySelector(`#${id}-picker`);
      const hex = layer.querySelector(`#${id}-hex`);
      if (picker) picker.value = value;
      if (hex) hex.value = value;
    };
    setColor('settings-accent', current.accent);
    setColor('settings-capture-bg', current.captureBg);
    layer.querySelectorAll('input[name="settings-density"]').forEach((input) => {
      input.checked = input.value === current.cardDensity;
    });
    layer.querySelectorAll('input[name="settings-image-fit"]').forEach((input) => {
      input.checked = input.value === current.imageFit;
    });
    layer.querySelectorAll('input[name="settings-label-font"]').forEach((input) => {
      input.checked = input.value === current.labelFont;
    });
    const fontCurrent = layer.querySelector('#settings-font-current');
    if (fontCurrent) fontCurrent.textContent = labelFontById(current.labelFont).name;
    const previewCard = layer.querySelector('.appearance-preview-card');
    if (previewCard) {
      previewCard.style.setProperty('--preview-bg', current.captureBg);
      previewCard.style.setProperty('--preview-ink', readableInk(current.captureBg));
    }
    layer.querySelector('.appearance-preview-accent')?.style.setProperty('--preview-accent', current.accent);
    const presetWrap = layer.querySelector('.color-presets');
    if (presetWrap) {
      presetWrap.innerHTML = current.colorPresets
        .map((hex) => `<span class="color-preset-wrap"><button type="button" class="color-preset" data-use-preset="${esc(hex)}" style="--swatch:${esc(hex)}" aria-label="Use ${esc(hex)}"></button><button type="button" class="preset-remove" data-remove-preset="${esc(hex)}" aria-label="Remove ${esc(hex)}">×</button></span>`)
        .join('');
    }
    updateEffectPreviews();
  };

  let writeQueue = Promise.resolve();
  const persist = (patch, message = '', rememberChange = true) => {
    const run = async () => {
      const current = normalizeAppSettings(state.library.settings);
      if (rememberChange) remember(current);
      markSettingsWrite();
      try {
        const data = await api('/api/settings', { method: 'PATCH', body: patch });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        syncAppearanceControls();
        syncUndo();
        if (message) showToast(message);
        return true;
      } catch (error) {
        showToast(error?.message || 'Could not save that appearance setting.');
        await refreshAfterWrite();
        return false;
      }
    };
    writeQueue = writeQueue.then(run, run);
    return writeQueue;
  };

  const bindColor = (id, key) => {
    const picker = layer.querySelector(`#${id}-picker`);
    const hex = layer.querySelector(`#${id}-hex`);
    const reset = layer.querySelector(`[data-reset-color="${id}"]`);
    const sync = (value, { pick = true, field = true } = {}) => {
      if (pick && picker) picker.value = value;
      if (field && hex) hex.value = value;
      const preview = layer.querySelector('.appearance-preview');
      if (preview && key === 'captureBg') {
        preview.querySelector('.appearance-preview-card')?.style.setProperty('--preview-bg', value);
        preview.querySelector('.appearance-preview-card')?.style.setProperty('--preview-ink', readableInk(value));
      }
      if (preview && key === 'accent') {
        preview.querySelector('.appearance-preview-accent')?.style.setProperty('--preview-accent', value);
      }
    };
    picker?.addEventListener('input', () => {
      remember(normalizeAppSettings(state.library.settings));
      syncUndo();
      sync(picker.value, { pick: false });
      state.library.settings[key] = picker.value;
      applyAppPreferences();
    }, { signal });
    picker?.addEventListener('change', () => persist({ [key]: picker.value }, '', false), { signal });
    hex?.addEventListener('input', () => {
      const value = normalizeHex(hex.value);
      if (!value) return;
      remember(normalizeAppSettings(state.library.settings));
      syncUndo();
      sync(value, { field: false });
      state.library.settings[key] = value;
      applyAppPreferences();
    }, { signal });
    hex?.addEventListener('change', () => {
      const value = normalizeHex(hex.value);
      if (value) persist({ [key]: value }, '', false);
    }, { signal });
    reset?.addEventListener('click', () => {
      const value = SHELF_DEFAULTS[key];
      remember(normalizeAppSettings(state.library.settings));
      syncUndo();
      sync(value);
      persist({ [key]: value }, 'Reset to default.', false);
    }, { signal });
  };
  bindColor('settings-accent', 'accent');
  bindColor('settings-capture-bg', 'captureBg');

  layer.querySelectorAll('input[name="settings-seasonal"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      seasonalPreview = SEASONAL_LABELS[input.value] ? input.value : 'off';
      updateEffectPreviews();
    }, { signal });
  });
  layer.querySelector('#settings-seasonal-apply')?.addEventListener('click', async () => {
    const value = seasonalPreview;
    const ok = await persist({ seasonalEffect: value }, value === 'off' ? 'Seasonal effect turned off.' : 'Seasonal effect applied.');
    if (ok) updateEffectPreviews();
  }, { signal });
  layer.querySelector('#settings-seasonal-off')?.addEventListener('click', async () => {
    seasonalPreview = 'off';
    const ok = await persist({ seasonalEffect: 'off' }, 'Seasonal effect turned off.');
    if (ok) updateEffectPreviews();
  }, { signal });

  layer.querySelectorAll('input[name="settings-button-style"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      buttonStylePreview = input.value === 'experimental' ? 'experimental' : 'current';
      updateEffectPreviews();
    }, { signal });
  });
  layer.querySelector('#settings-button-style-apply')?.addEventListener('click', async () => {
    const ok = await persist({ buttonStyle: buttonStylePreview }, buttonStylePreview === 'experimental' ? 'Experimental button style applied.' : 'Current button style applied.');
    if (ok) updateEffectPreviews();
  }, { signal });
  layer.querySelector('#settings-button-style-current')?.addEventListener('click', async () => {
    buttonStylePreview = 'current';
    const ok = await persist({ buttonStyle: 'current' }, 'Current button style restored.');
    if (ok) updateEffectPreviews();
  }, { signal });
  updateEffectPreviews();

  layer.querySelector('#settings-add-preset')?.addEventListener('click', () => {
    const current = normalizeAppSettings(state.library.settings);
    const value = current.captureBg;
    if (current.colorPresets.includes(value)) {
      showToast('That colour is already saved.');
      return;
    }
    remember(current);
    syncUndo();
    persist({ colorPresets: [...current.colorPresets, value].slice(0, 8) }, 'Colour preset added.', false);
  }, { signal });

  layer.addEventListener('click', (event) => {
    const remove = event.target.closest?.('[data-remove-preset]');
    if (remove) {
      const current = normalizeAppSettings(state.library.settings);
      const next = current.colorPresets.filter((hex) => hex !== remove.dataset.removePreset);
      remember(current);
      syncUndo();
      persist({ colorPresets: next.length ? next : [...COLOR_PRESETS] }, 'Colour preset removed.', false);
      return;
    }
    const use = event.target.closest?.('[data-use-preset]');
    if (use) {
      const value = use.dataset.usePreset;
      const picker = layer.querySelector('#settings-capture-bg-picker');
      const hex = layer.querySelector('#settings-capture-bg-hex');
      if (picker) picker.value = value;
      if (hex) hex.value = value;
      remember(normalizeAppSettings(state.library.settings));
      syncUndo();
      persist({ captureBg: value }, 'Background preset applied.', false);
    }
  }, { signal });

  layer.querySelectorAll('[data-collection-color]').forEach((input) => {
    input.addEventListener('change', async () => {
      const id = input.dataset.collectionColor;
      try {
        await api(`/api/collections/${encodeURIComponent(id)}`, { method: 'PATCH', body: { color: input.value } });
        await refreshAfterWrite();
        showToast('Collection palette saved.');
      } catch (error) {
        showToast(error?.message || 'Could not save that collection colour.');
      }
    }, { signal });
  });
  layer.querySelectorAll('[data-reset-collection]').forEach((button) => {
    button.addEventListener('click', async () => {
      const id = button.dataset.resetCollection;
      try {
        await api(`/api/collections/${encodeURIComponent(id)}`, { method: 'PATCH', body: { color: COLOR_PRESETS[0] } });
        await refreshAfterWrite();
        showToast('Collection palette reset.');
      } catch (error) {
        showToast(error?.message || 'Could not reset that collection colour.');
      }
    }, { signal });
  });

  layer.querySelectorAll('input[name="settings-density"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      remember(normalizeAppSettings(state.library.settings));
      syncUndo();
      state.library.settings.cardDensity = input.value;
      applyAppPreferences();
      persist({ cardDensity: input.value, imageFit: normalizeAppSettings(state.library.settings).imageFit }, 'Card density saved.', false);
    }, { signal });
  });
  layer.querySelectorAll('input[name="settings-image-fit"]').forEach((input) => {
    input.addEventListener('change', () => {
      if (!input.checked) return;
      remember(normalizeAppSettings(state.library.settings));
      syncUndo();
      state.library.settings.imageFit = input.value;
      applyAppPreferences();
      persist({ cardDensity: normalizeAppSettings(state.library.settings).cardDensity, imageFit: input.value }, 'Image fit saved.', false);
    }, { signal });
  });

  layer.querySelector('#settings-reset-layout')?.addEventListener('click', () => {
    remember(normalizeAppSettings(state.library.settings));
    syncUndo();
    persist({ cardDensity: SHELF_DEFAULTS.cardDensity, imageFit: SHELF_DEFAULTS.imageFit }, 'Layout reset.', false);
  }, { signal });

  undoButton?.addEventListener('click', async () => {
    if (!lastAppearance) return;
    const previous = lastAppearance;
    lastAppearance = null;
    syncUndo();
    await persist(previous, 'Last appearance change undone.', false);
  }, { signal });

  layer.querySelector('#settings-reset-appearance')?.addEventListener('click', () => {
    const current = normalizeAppSettings(state.library.settings);
    openConfirm({
      eyebrow: 'Reset appearance',
      title: 'Reset all appearance settings?',
      bodyHtml: `<p>This will reset the accent, default capture background, saved colour presets, card density, image fit, label font, seasonal effect, and button style. Collection palettes and the #000505 canvas stay unchanged.</p><div class="reset-preview"><span style="background:${esc(SHELF_DEFAULTS.accent)}"></span><span style="background:${esc(SHELF_DEFAULTS.captureBg)}"></span><span>Default accent and capture background</span></div>`,
      confirmLabel: 'Reset appearance',
      danger: false,
      onConfirm: async () => {
        remember(current);
        const data = await api('/api/settings', {
          method: 'PATCH',
          body: {
            accent: SHELF_DEFAULTS.accent,
            captureBg: SHELF_DEFAULTS.captureBg,
            cardDensity: SHELF_DEFAULTS.cardDensity,
            imageFit: SHELF_DEFAULTS.imageFit,
            colorPresets: SHELF_DEFAULTS.colorPresets,
            labelFont: SHELF_DEFAULTS.labelFont,
            seasonalEffect: SHELF_DEFAULTS.seasonalEffect,
            buttonStyle: SHELF_DEFAULTS.buttonStyle,
          },
        });
        state.library.settings = normalizeAppSettings(data.settings);
        markSettingsWrite();
        applyAppPreferences();
        syncAppearanceControls();
        syncUndo();
        showToast('Appearance reset.');
      },
    });
  }, { signal });
}
