/* App icon picker: square crop preview, local copy, and Tauri window icon update. */

import { api, showToast } from './core.js';
import { esc, icon } from './utils.js';

const SIZE = 256;

export function appIconSettingsMarkup() {
  return `<section class="settings-section" id="settings-app-icon" aria-labelledby="settings-app-icon-title">
    <div class="settings-section-head"><div><p class="eyebrow">07 <span class="eyebrow-slash">/</span> App icon</p><h3 id="settings-app-icon-title">Change the beast icon</h3></div><span class="fine">PNG or JPG</span></div>
    <p class="settings-lede">Choose an image, then crop it to a square. The running window and taskbar update when you apply it. The executable and installer keep the built-in icon unless rebuilt with new icon assets; a pinned taskbar shortcut may need to be refreshed or re-pinned by Windows.</p>
    <div class="app-icon-editor">
      <div class="app-icon-preview-wrap"><canvas id="settings-icon-canvas" width="${SIZE}" height="${SIZE}" aria-label="Square app icon preview"></canvas><span class="fine">256 × 256 crop · small-size check</span><span class="app-icon-small" aria-hidden="true"><canvas id="settings-icon-small-48" width="48" height="48"></canvas><canvas id="settings-icon-small-32" width="32" height="32"></canvas><canvas id="settings-icon-small-16" width="16" height="16"></canvas></span></div>
      <div class="app-icon-controls">
        <label class="field"><span class="field-label">Image</span><input id="settings-icon-file" type="file" accept="image/png,image/jpeg,image/webp" /></label>
        <label class="range-field"><span class="range-top"><span class="field-label">Zoom</span><output id="settings-icon-zoom-value">1.0×</output></span><input id="settings-icon-zoom" type="range" min="1" max="3" step="0.05" value="1" /></label>
        <label class="range-field"><span class="range-top"><span class="field-label">Horizontal position</span><output id="settings-icon-x-value">0</output></span><input id="settings-icon-x" type="range" min="-100" max="100" step="1" value="0" /></label>
        <label class="range-field"><span class="range-top"><span class="field-label">Vertical position</span><output id="settings-icon-y-value">0</output></span><input id="settings-icon-y" type="range" min="-100" max="100" step="1" value="0" /></label>
        <p class="field-help" id="settings-icon-pan-hint">Choose an image to pan. A square crop needs Zoom above 1.0× before a slider has room to move.</p>
        <p class="form-error" id="settings-icon-error" role="alert" hidden></p>
        <div class="app-icon-actions"><button type="button" class="btn btn-accent btn-small" id="settings-icon-apply" disabled>Apply icon</button><button type="button" class="btn btn-quiet btn-small" id="settings-icon-reset">Reset to default</button></div>
      </div>
    </div>
  </section>`;
}

function drawIcon(canvas, image, zoom, offsetX, offsetY, size = SIZE) {
  if (!canvas) return;
  const context = canvas.getContext('2d');
  if (!context) return;
  context.clearRect(0, 0, size, size);
  context.fillStyle = '#000505';
  context.fillRect(0, 0, size, size);
  if (!image) return;
  const base = Math.max(size / image.naturalWidth, size / image.naturalHeight);
  const scale = base * zoom;
  const width = image.naturalWidth * scale;
  const height = image.naturalHeight * scale;
  const x = (size - width) / 2 + (offsetX / 100) * (width - size) * 0.5;
  const y = (size - height) / 2 + (offsetY / 100) * (height - size) * 0.5;
  context.drawImage(image, x, y, width, height);
}

async function invokeTauri(command, args = {}) {
  const invoke = window.__TAURI_INTERNALS__?.invoke || window.__TAURI__?.core?.invoke;
  if (typeof invoke !== 'function') return false;
  await invoke(command, args);
  return true;
}

async function readSavedIcon() {
  let response;
  try {
    response = await fetch('/api/app-icon', { cache: 'no-store' });
  } catch {
    throw new Error('Could not read the saved app icon. Nothing was changed.');
  }
  if (response.status === 404) return { existed: false, blob: null };
  if (!response.ok) throw new Error('Could not read the saved app icon. Nothing was changed.');
  return { existed: true, blob: await response.blob() };
}

async function restoreSavedIcon(previous) {
  if (!previous) return false;
  if (previous.existed && previous.blob) {
    await api('/api/app-icon', {
      method: 'POST',
      body: previous.blob,
      headers: { 'Content-Type': 'image/png' },
    });
    return true;
  }
  await api('/api/app-icon', { method: 'DELETE' });
  return true;
}

function errorMessage(error, fallback) {
  return (typeof error === 'string' ? error : error?.message) || fallback;
}

export function bindAppIconSettings(layer, signal) {
  const canvas = layer.querySelector('#settings-icon-canvas');
  const fileInput = layer.querySelector('#settings-icon-file');
  const zoomInput = layer.querySelector('#settings-icon-zoom');
  const xInput = layer.querySelector('#settings-icon-x');
  const yInput = layer.querySelector('#settings-icon-y');
  const applyButton = layer.querySelector('#settings-icon-apply');
  const resetButton = layer.querySelector('#settings-icon-reset');
  const errorElement = layer.querySelector('#settings-icon-error');
  const smallCanvases = [
    [layer.querySelector('#settings-icon-small-48'), 48],
    [layer.querySelector('#settings-icon-small-32'), 32],
    [layer.querySelector('#settings-icon-small-16'), 16],
  ];
  let image = null;

  const showError = (message) => {
    if (!errorElement) return;
    errorElement.textContent = message;
    errorElement.hidden = !message;
  };
  const redraw = () => {
    const zoom = Number(zoomInput?.value || 1);
    const offsetX = Number(xInput?.value || 0);
    const offsetY = Number(yInput?.value || 0);
    drawIcon(canvas, image, zoom, offsetX, offsetY);
    smallCanvases.forEach(([small, size]) => drawIcon(small, image, zoom, offsetX, offsetY, size));
    const zoomValue = layer.querySelector('#settings-icon-zoom-value');
    const xValue = layer.querySelector('#settings-icon-x-value');
    const yValue = layer.querySelector('#settings-icon-y-value');
    const panHint = layer.querySelector('#settings-icon-pan-hint');
    if (zoomValue) zoomValue.textContent = `${Number(zoomInput?.value || 1).toFixed(2)}×`;
    if (xValue) xValue.textContent = String(xInput?.value || 0);
    if (yValue) yValue.textContent = String(yInput?.value || 0);
    let canPanX = false;
    let canPanY = false;
    if (image && image.naturalWidth && image.naturalHeight && canvas) {
      const base = Math.max(canvas.width / image.naturalWidth, canvas.height / image.naturalHeight);
      canPanX = image.naturalWidth * base * zoom - canvas.width > 0.5;
      canPanY = image.naturalHeight * base * zoom - canvas.height > 0.5;
    }
    if (xInput) {
      xInput.disabled = !canPanX;
      if (!canPanX) xInput.value = '0';
    }
    if (yInput) {
      yInput.disabled = !canPanY;
      if (!canPanY) yInput.value = '0';
    }
    if (xValue) xValue.textContent = xInput?.disabled ? 'No room to pan' : String(xInput?.value || 0);
    if (yValue) yValue.textContent = yInput?.disabled ? 'No room to pan' : String(yInput?.value || 0);
    if (panHint) {
      if (!image) panHint.textContent = 'Choose an image to pan. A square crop needs Zoom above 1.0× before a slider has room to move.';
      else if (!canPanX && !canPanY) panHint.textContent = 'This image fills the square with no spare room. Zoom in to pan in either direction.';
      else if (!canPanX) panHint.textContent = 'Zoom in to pan left and right. The vertical slider is active.';
      else if (!canPanY) panHint.textContent = 'Zoom in to pan up and down. The horizontal slider is active.';
      else panHint.textContent = 'Both position sliders are active. Move them to choose which part of the image shows.';
    }
  };

  fileInput?.addEventListener('change', () => {
    const file = fileInput.files?.[0];
    if (!file) return;
    showError('');
    const url = URL.createObjectURL(file);
    const next = new Image();
    next.onload = () => {
      image = next;
      if (applyButton) applyButton.disabled = false;
      redraw();
      URL.revokeObjectURL(url);
    };
    next.onerror = () => {
      URL.revokeObjectURL(url);
      showError('That image could not be loaded. Choose a PNG or JPG.');
    };
    next.src = url;
  });
  [zoomInput, xInput, yInput].forEach((input) => input?.addEventListener('input', redraw, { signal }));

  applyButton?.addEventListener('click', async () => {
    if (!image) return;
    applyButton.disabled = true;
    showError('');
    let previous = null;
    let uploaded = false;
    try {
      const blob = await new Promise((resolve) => canvas.toBlob(resolve, 'image/png'));
      if (!blob) throw new Error('The icon could not be converted.');
      /* Keep the previous saved icon so a native failure can restore it before the next launch. */
      previous = await readSavedIcon();
      await api('/api/app-icon', {
        method: 'POST',
        body: blob,
        headers: { 'Content-Type': 'image/png' },
      });
      uploaded = true;
      const bytes = Array.from(new Uint8Array(await blob.arrayBuffer()));
      let native = false;
      let nativeError = null;
      try {
        native = await invokeTauri('set_app_icon', { bytes });
      } catch (error) {
        nativeError = error;
      }
      if (nativeError !== null) {
        let restored = false;
        try {
          restored = await restoreSavedIcon(previous);
          uploaded = false;
        } catch {
          restored = false;
        }
        showError(
          restored
            ? `${errorMessage(nativeError, 'The desktop window rejected that icon.')} The previous icon state was restored.`
            : `${errorMessage(nativeError, 'The desktop window rejected that icon.')} The previous icon could not be restored automatically. Apply or reset it again.`
        );
        return;
      }
      const link = document.querySelector('link[rel="icon"]');
      if (link) link.href = `/api/app-icon?v=${Date.now()}`;
      showToast(native ? 'App icon updated.' : 'Icon saved. The desktop window applies it; this browser tab may keep its old icon.');
    } catch (error) {
      if (uploaded) {
        try {
          await restoreSavedIcon(previous);
        } catch {
          /* the original error below is still the most useful message */
        }
      }
      showError(errorMessage(error, 'Could not apply that icon.'));
    } finally {
      applyButton.disabled = !image;
    }
  }, { signal });

  resetButton?.addEventListener('click', async () => {
    resetButton.disabled = true;
    showError('');
    let previous = null;
    let removed = false;
    try {
      previous = await readSavedIcon();
      await api('/api/app-icon', { method: 'DELETE' });
      removed = true;
      let native = false;
      let nativeError = null;
      try {
        native = await invokeTauri('reset_app_icon');
      } catch (error) {
        nativeError = error;
      }
      if (nativeError !== null) {
        let restored = false;
        try {
          restored = await restoreSavedIcon(previous);
          removed = false;
        } catch {
          restored = false;
        }
        showError(
          restored
            ? `${errorMessage(nativeError, 'The desktop window rejected the reset.')} The previous icon state was restored.`
            : `${errorMessage(nativeError, 'The desktop window rejected the reset.')} The previous icon could not be restored automatically. Apply or reset it again.`
        );
        return;
      }
      const link = document.querySelector('link[rel="icon"]');
      if (link) link.href = '/app-icon.png';
      showToast(native ? 'Default app icon restored.' : 'Default icon restored for the desktop app.');
    } catch (error) {
      if (removed) {
        try {
          await restoreSavedIcon(previous);
        } catch {
          /* the original error below is still the most useful message */
        }
      }
      showError(errorMessage(error, 'Could not reset the icon.'));
    } finally {
      resetButton.disabled = false;
    }
  }, { signal });

  redraw();
}
