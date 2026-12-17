/* Shared non-destructive cover framing dialog. Stores a crop rectangle only; source images are untouched. */

import { openBaseModal, closeBaseModal, $ } from './core.js';
import { esc } from './utils.js';
import { normalizeCropValue } from './covers.js';

const MAX_ZOOM = 5;
const MIN_ZOOM = 1;

function clamp(value, min, max) {
  return Math.min(max, Math.max(min, value));
}

/**
 * Open the shared cover adjuster.
 * @param {object} options
 * @param {string} options.src image URL
 * @param {object|null} options.crop saved normalized crop {x,y,w,h} or null
 * @param {number} options.aspect destination cover width / height
 * @param {string} options.title name of the item, shelf, collection, project, or app
 * @param {string} options.destination human label for where the cover appears
 * @param {(crop: object|null) => Promise<void>|void} options.onSave persists the new crop (null = default, no crop)
 */
export function openCoverAdjuster({ src, crop: initialCrop = null, aspect = 0.75, title = '', destination = 'cover', onSave }) {
  const safeAspect = Number.isFinite(aspect) && aspect > 0.1 && aspect < 10 ? aspect : 0.75;
  const state = {
    crop: normalizeCropValue(initialCrop),
    reset: !normalizeCropValue(initialCrop),
    ready: false,
    busy: false,
    natW: 0,
    natH: 0,
    rawMaxW: 1,
    maxW: 1,
    minW: 1,
    drag: null,
  };

  const html = `
    <section class="modal cover-adjust-modal" role="dialog" aria-modal="true" aria-labelledby="cover-adjust-title">
      <header class="cover-adjust-head">
        <p class="eyebrow">Cover framing</p>
        <h2 class="sheet-title" id="cover-adjust-title">Adjust cover</h2>
        <p class="cover-adjust-sub">${esc(title || 'Cover')} <span aria-hidden="true">·</span> ${esc(destination)}</p>
      </header>
      <div class="cover-adjust-layout">
        <div class="cover-adjust-workspace">
          <div class="cover-adjust-stage" id="cover-adjust-stage">
            <img class="cover-adjust-source" id="cover-adjust-source" src="${esc(src)}" alt="" draggable="false" decoding="async">
            <div class="cover-adjust-canvas" id="cover-adjust-canvas" hidden>
              <div class="cover-adjust-frame" id="cover-adjust-frame" tabindex="0" role="group"
                aria-roledescription="crop frame"
                aria-label="Cover crop frame. Use arrow keys to move the frame, plus and minus to zoom, Shift for larger steps."
                aria-keyshortcuts="ArrowLeft ArrowRight ArrowUp ArrowDown + -">
                <span class="cover-adjust-grid" aria-hidden="true"></span>
                <span class="cover-adjust-handle cover-adjust-handle--tl" data-crop-handle="tl" aria-hidden="true"></span>
                <span class="cover-adjust-handle cover-adjust-handle--tr" data-crop-handle="tr" aria-hidden="true"></span>
                <span class="cover-adjust-handle cover-adjust-handle--bl" data-crop-handle="bl" aria-hidden="true"></span>
                <span class="cover-adjust-handle cover-adjust-handle--br" data-crop-handle="br" aria-hidden="true"></span>
              </div>
            </div>
            <p class="cover-adjust-error" id="cover-adjust-error" role="alert" hidden></p>
            <p class="cover-adjust-loading" id="cover-adjust-loading">Loading image…</p>
          </div>
          <p class="cover-adjust-hint">Drag the frame to choose the visible area, or drag the image beneath it. Use the corner handles to resize. Keyboard: arrows move, <kbd>+</kbd> and <kbd>−</kbd> resize, Shift moves faster.</p>
          <p class="sr-only" id="cover-adjust-live" aria-live="polite"></p>
        </div>
        <aside class="cover-adjust-side" aria-label="Preview and options">
          <p class="field-label">Live preview</p>
          <div class="cover-adjust-preview" id="cover-adjust-preview">
            <img id="cover-adjust-preview-img" src="${esc(src)}" alt="" draggable="false">
          </div>
          <div class="cover-adjust-zoom-row">
            <label class="field-label" for="cover-adjust-zoom">Zoom</label>
            <output id="cover-adjust-zoom-value" for="cover-adjust-zoom">1.0×</output>
          </div>
          <input type="range" id="cover-adjust-zoom" min="${MIN_ZOOM}" max="${MAX_ZOOM}" step="0.01" value="1" aria-label="Zoom crop frame">
          <button type="button" class="btn btn-outline btn-small cover-adjust-reset" id="cover-adjust-reset" disabled>Reset position</button>
          <p class="cover-adjust-note">The original image stays unchanged. This positions it for ${esc(destination)} only.</p>
        </aside>
      </div>
      <p class="form-error" id="cover-adjust-form-error" role="alert" hidden></p>
      <footer class="modal-foot cover-adjust-foot">
        <button type="button" class="btn btn-quiet" data-close-modal>Cancel</button>
        <button type="button" class="btn btn-accent" id="cover-adjust-save" disabled>Save position</button>
      </footer>
    </section>`;

  openBaseModal({
    kind: 'cover-adjust',
    html,
    stacked: true,
    onReady: (layer, signal) => {
      const stage = $('#cover-adjust-stage', layer);
      const sourceImg = $('#cover-adjust-source', layer);
      const canvas = $('#cover-adjust-canvas', layer);
      const frame = $('#cover-adjust-frame', layer);
      const preview = $('#cover-adjust-preview', layer);
      const previewImg = $('#cover-adjust-preview-img', layer);
      const zoomInput = $('#cover-adjust-zoom', layer);
      const zoomValue = $('#cover-adjust-zoom-value', layer);
      const resetButton = $('#cover-adjust-reset', layer);
      const saveButton = $('#cover-adjust-save', layer);
      const errorElement = $('#cover-adjust-error', layer);
      const formError = $('#cover-adjust-form-error', layer);
      const loading = $('#cover-adjust-loading', layer);
      const live = $('#cover-adjust-live', layer);
      preview.style.aspectRatio = String(safeAspect);

      const defaultCrop = () => {
        const h = state.maxW / state.rawMaxW;
        return { x: (1 - state.maxW) / 2, y: (1 - h) / 2, w: state.maxW, h };
      };

      const clampCrop = (next) => ({
        x: clamp(next.x, 0, 1 - next.w),
        y: clamp(next.y, 0, 1 - next.h),
        w: next.w,
        h: next.h,
      });

      const imageRect = () => sourceImg.getBoundingClientRect();
      const stageRect = () => stage.getBoundingClientRect();

      // Fit the image inside the stage, scaling small images up so the frame and handles stay usable.
      const layoutSource = () => {
        if (!state.ready || !state.natW || !state.natH) return;
        const availW = stage.clientWidth;
        const availH = stage.clientHeight;
        if (!availW || !availH) return;
        const scale = Math.min(availW / state.natW, availH / state.natH);
        sourceImg.style.width = `${Math.max(1, state.natW * scale).toFixed(2)}px`;
        sourceImg.style.height = `${Math.max(1, state.natH * scale).toFixed(2)}px`;
      };

      const layoutCanvas = () => {
        if (!state.ready) return;
        const img = imageRect();
        const host = stageRect();
        canvas.style.left = `${img.left - host.left + stage.scrollLeft}px`;
        canvas.style.top = `${img.top - host.top + stage.scrollTop}px`;
        canvas.style.width = `${img.width}px`;
        canvas.style.height = `${img.height}px`;
      };

      const applyCropToPreview = () => {
        const c = state.crop || defaultCrop();
        previewImg.style.width = `${100 / c.w}%`;
        previewImg.style.height = `${100 / c.h}%`;
        previewImg.style.left = `${(-c.x / c.w) * 100}%`;
        previewImg.style.top = `${(-c.y / c.h) * 100}%`;
        previewImg.style.objectFit = 'fill';
      };

      const render = ({ announce = false } = {}) => {
        if (!state.ready || !state.crop) return;
        layoutSource();
        layoutCanvas();
        const c = state.crop;
        frame.style.left = `${c.x * 100}%`;
        frame.style.top = `${c.y * 100}%`;
        frame.style.width = `${c.w * 100}%`;
        frame.style.height = `${c.h * 100}%`;
        const zoom = clamp(state.maxW / c.w, MIN_ZOOM, MAX_ZOOM);
        zoomInput.value = zoom.toFixed(2);
        zoomValue.textContent = `${zoom.toFixed(1)}×`;
        resetButton.disabled = Boolean(state.reset);
        applyCropToPreview();
        if (announce) {
          live.textContent = `Crop frame at ${Math.round(c.x * 100)}% from left, ${Math.round(c.y * 100)}% from top, ${Math.round(c.w * 100)}% wide and ${Math.round(c.h * 100)}% tall.`;
        }
      };

      const setCrop = (next, { reset = false, announce = false } = {}) => {
        state.crop = clampCrop(next);
        state.reset = reset;
        render({ announce });
      };

      const setZoom = (zoomValueRaw, { announce = false } = {}) => {
        if (!state.ready || !state.crop) return;
        const z = clamp(Number(zoomValueRaw), MIN_ZOOM, MAX_ZOOM);
        const w = clamp(state.maxW / z, state.minW, state.maxW);
        const h = w / state.rawMaxW;
        const centerX = state.crop.x + state.crop.w / 2;
        const centerY = state.crop.y + state.crop.h / 2;
        state.crop = clampCrop({ x: centerX - w / 2, y: centerY - h / 2, w, h });
        state.reset = false;
        render({ announce });
      };

      const init = () => {
        const natW = sourceImg.naturalWidth;
        const natH = sourceImg.naturalHeight;
        if (!natW || !natH) return;
        state.natW = natW;
        state.natH = natH;
        const imageAspect = natW / natH;
        state.rawMaxW = safeAspect / imageAspect;
        state.maxW = Math.min(1, state.rawMaxW);
        state.minW = state.maxW / MAX_ZOOM;
        state.ready = true;
        loading.hidden = true;
        canvas.hidden = false;
        errorElement.hidden = true;
        zoomInput.disabled = false;
        saveButton.disabled = false;
        const initial = normalizeCropValue(initialCrop);
        if (initial) {
          // Keep the saved rectangle; enforce the destination aspect against this image.
          const w = clamp(initial.w, state.minW, state.maxW);
          const h = w / state.rawMaxW;
          state.crop = clampCrop({ x: initial.x, y: initial.y, w, h });
          state.reset = false;
        } else {
          state.crop = defaultCrop();
          state.reset = true;
        }
        render();
        requestAnimationFrame(() => render());
      };

      const fail = () => {
        loading.hidden = true;
        canvas.hidden = true;
        saveButton.disabled = true;
        resetButton.disabled = true;
        zoomInput.disabled = true;
        errorElement.textContent = 'This image could not be loaded. The cover was not changed.';
        errorElement.hidden = false;
      };

      sourceImg.addEventListener('load', init, { signal: signal.signal });
      sourceImg.addEventListener('error', fail, { signal: signal.signal });
      if (sourceImg.complete) {
        if (sourceImg.naturalWidth > 0) init();
        else if (sourceImg.src) fail();
      }

      const onResize = () => render();
      window.addEventListener('resize', onResize, { signal: signal.signal });
      if (typeof ResizeObserver === 'function') {
        const observer = new ResizeObserver(() => render());
        observer.observe(stage);
        signal.addEventListener('abort', () => observer.disconnect(), { once: true });
      }

      const normalizePointer = (event) => {
        const rect = imageRect();
        return {
          x: (event.clientX - rect.left) / rect.width,
          y: (event.clientY - rect.top) / rect.height,
          rect,
        };
      };

      stage.addEventListener(
        'pointerdown',
        (event) => {
          if (!state.ready || state.busy) return;
          if (event.pointerType === 'mouse' && event.button !== 0) return;
          const handle = event.target.closest?.('[data-crop-handle]');
          const onFrame = Boolean(event.target.closest?.('#cover-adjust-frame'));
          const insideImage = (() => {
            const rect = imageRect();
            return event.clientX >= rect.left && event.clientX <= rect.right && event.clientY >= rect.top && event.clientY <= rect.bottom;
          })();
          if (!handle && !onFrame && !insideImage) return;
          event.preventDefault();
          const start = { ...state.crop };
          if (handle) {
            state.drag = { mode: 'resize', corner: handle.dataset.cropHandle, startX: event.clientX, startY: event.clientY, start };
          } else if (onFrame) {
            state.drag = { mode: 'move', startX: event.clientX, startY: event.clientY, start };
            frame.focus({ preventScroll: true });
          } else {
            state.drag = { mode: 'pan', startX: event.clientX, startY: event.clientY, start };
          }
          try {
            stage.setPointerCapture(event.pointerId);
          } catch {
            /* pointer capture is optional */
          }
        },
        { signal: signal.signal }
      );

      stage.addEventListener(
        'pointermove',
        (event) => {
          const drag = state.drag;
          if (!drag || !state.ready) return;
          event.preventDefault();
          const rect = imageRect();
          const dx = (event.clientX - drag.startX) / rect.width;
          const dy = (event.clientY - drag.startY) / rect.height;
          const start = drag.start;
          if (drag.mode === 'move' || drag.mode === 'pan') {
            const sign = drag.mode === 'move' ? 1 : -1;
            state.crop = clampCrop({
              x: start.x + sign * dx,
              y: start.y + sign * dy,
              w: start.w,
              h: start.h,
            });
          } else {
            const corner = drag.corner;
            const anchorLeft = corner === 'br' || corner === 'tr';
            const anchorTop = corner === 'br' || corner === 'bl';
            const anchorX = anchorLeft ? start.x : start.x + start.w;
            const anchorY = anchorTop ? start.y : start.y + start.h;
            const horizontalDelta = anchorLeft ? dx : -dx;
            const verticalDelta = anchorTop ? dy : -dy;
            const useVertical = Math.abs(verticalDelta) * rect.height * state.rawMaxW > Math.abs(horizontalDelta) * rect.width;
            let w = useVertical ? (start.h + verticalDelta) * state.rawMaxW : start.w + horizontalDelta;
            w = clamp(w, state.minW, state.maxW);
            const h = w / state.rawMaxW;
            state.crop = clampCrop({
              x: anchorLeft ? anchorX : anchorX - w,
              y: anchorTop ? anchorY : anchorY - h,
              w,
              h,
            });
          }
          state.reset = false;
          render();
        },
        { signal: signal.signal }
      );

      const endDrag = (event) => {
        if (!state.drag) return;
        state.drag = null;
        try {
          stage.releasePointerCapture(event.pointerId);
        } catch {
          /* ignore */
        }
        render({ announce: true });
      };
      stage.addEventListener('pointerup', endDrag, { signal: signal.signal });
      stage.addEventListener('pointercancel', endDrag, { signal: signal.signal });

      frame.addEventListener(
        'keydown',
        (event) => {
          if (!state.ready || state.busy) return;
          const step = event.shiftKey ? 0.1 : 0.03;
          let handled = true;
          const next = { ...state.crop };
          switch (event.key) {
            case 'ArrowLeft':
              next.x -= step;
              break;
            case 'ArrowRight':
              next.x += step;
              break;
            case 'ArrowUp':
              next.y -= step;
              break;
            case 'ArrowDown':
              next.y += step;
              break;
            case '+':
            case '=':
              setZoom(state.maxW / state.crop.w + 0.25, { announce: true });
              event.preventDefault();
              return;
            case '-':
            case '_':
              setZoom(state.maxW / state.crop.w - 0.25, { announce: true });
              event.preventDefault();
              return;
            default:
              handled = false;
          }
          if (!handled) return;
          event.preventDefault();
          setCrop(next, { announce: true });
        },
        { signal: signal.signal }
      );

      zoomInput.addEventListener(
        'input',
        () => {
          setZoom(zoomInput.value);
        },
        { signal: signal.signal }
      );
      zoomInput.addEventListener(
        'change',
        () => {
          setZoom(zoomInput.value, { announce: true });
        },
        { signal: signal.signal }
      );

      resetButton.addEventListener(
        'click',
        () => {
          if (!state.ready) return;
          setCrop(defaultCrop(), { reset: true, announce: true });
          frame.focus({ preventScroll: true });
        },
        { signal: signal.signal }
      );

      saveButton.addEventListener(
        'click',
        async () => {
          if (!state.ready || state.busy || !state.crop) return;
          state.busy = true;
          saveButton.disabled = true;
          formError.hidden = true;
          const originalLabel = saveButton.textContent;
          saveButton.textContent = 'Saving…';
          try {
            await onSave(state.reset ? null : { ...state.crop });
            closeBaseModal();
          } catch (error) {
            state.busy = false;
            saveButton.disabled = false;
            saveButton.textContent = originalLabel;
            formError.textContent = error?.message || 'Could not save the cover position. Try again.';
            formError.hidden = false;
          }
        },
        { signal: signal.signal }
      );
    },
  });
}
