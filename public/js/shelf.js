/* Opening shelf: click a column, expand into its collection view, and return to the shelf row. */

import { state, prefersReducedMotion } from './core.js';
import { renderView } from './views.js';

const EASE = 'cubic-bezier(0.22, 0.61, 0.36, 1)';
let closing = false;
let enterTimer = null;

function slotNumber(value) {
  const slot = Number(value);
  return Number.isInteger(slot) && slot >= 0 && slot <= 4 ? slot : null;
}

function plainRect(rect) {
  return { left: rect.left, top: rect.top, width: rect.width, height: rect.height };
}

function clearEnteringState(stage) {
  if (enterTimer) {
    clearTimeout(enterTimer);
    enterTimer = null;
  }
  if (!stage) return;
  stage.classList.remove('is-entering');
  stage.style.removeProperty('transform');
  stage.style.removeProperty('transform-origin');
  const visual = stage.querySelector('.shelf-stage-visual');
  const panel = stage.querySelector('.shelf-stage-panel');
  [visual, panel].forEach((element) => {
    if (!element) return;
    element.style.removeProperty('flex');
    element.style.removeProperty('flex-basis');
    element.style.removeProperty('transition');
    element.style.removeProperty('opacity');
  });
}

/* ------------------------------------------------------------------ */
/* Open: selected column stays, siblings fade, panel widens into view  */
/* ------------------------------------------------------------------ */

function playSiblingGhost(shelf, activeSlot, shelfRect) {
  const ghost = shelf.cloneNode(true);
  ghost.classList.add('shelf-ghosts');
  ghost.setAttribute('aria-hidden', 'true');
  ghost.inert = true;
  ghost.querySelectorAll('[id]').forEach((element) => element.removeAttribute('id'));
  const ghostActive = ghost.querySelector(`.shelf-tile[data-shelf-slot="${activeSlot}"]`);
  if (ghostActive) ghostActive.style.visibility = 'hidden';
  Object.assign(ghost.style, {
    position: 'fixed',
    left: `${shelfRect.left}px`,
    top: `${shelfRect.top}px`,
    width: `${shelfRect.width}px`,
    margin: '0',
    zIndex: '8',
    pointerEvents: 'none',
  });
  document.body.appendChild(ghost);
  ghost
    .animate(
      [
        { opacity: 1, transform: 'scale(1)', filter: 'blur(0px)' },
        { opacity: 0, transform: 'scale(0.985)', filter: 'blur(2px)' },
      ],
      { duration: 320, easing: 'ease-out', fill: 'forwards' }
    )
    .finished.catch(() => {})
    .finally(() => ghost.remove());
}

function playSelectNumeral(slot) {
  if (window.matchMedia('(max-width: 760px)').matches) return;
  const numeral = document.createElement('span');
  numeral.className = 'shelf-transition-no';
  numeral.setAttribute('aria-hidden', 'true');
  numeral.textContent = String(slot + 1);
  document.body.appendChild(numeral);
  numeral
    .animate(
      [
        { opacity: 0, transform: 'translateY(22px)' },
        { opacity: 0.72, transform: 'translateY(0)', offset: 0.3 },
        { opacity: 0.72, transform: 'translateY(0)', offset: 0.62 },
        { opacity: 0, transform: 'translateY(-8px)' },
      ],
      { duration: 760, easing: 'ease-out', fill: 'both' }
    )
    .finished.catch(() => {})
    .finally(() => numeral.remove());
}

function playStageEnter(stage, fromRect) {
  const visual = stage.querySelector('.shelf-stage-visual');
  const panel = stage.querySelector('.shelf-stage-panel');
  if (!visual || !panel) return;

  const last = plainRect(stage.getBoundingClientRect());
  if (!fromRect || !last.width || !last.height) return;
  const dx = fromRect.left - last.left;
  const dy = fromRect.top - last.top;
  const sx = fromRect.width / Math.max(1, last.width);
  const sy = fromRect.height / Math.max(1, last.height);
  const share = Math.min(40, Math.max(15, Number(state.library.settings?.shelfShare) || 20));
  const stacked = window.matchMedia('(max-width: 900px)').matches;

  stage.classList.add('is-entering');
  panel.style.opacity = '0';
  panel.style.overflow = 'hidden';
  if (!stacked) {
    visual.style.flex = '0 0 100%';
    panel.style.flex = '0 0 0%';
  }

  const flip = stage.animate(
    [
      { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
      { transformOrigin: 'top left', transform: 'translate(0, 0) scale(1, 1)' },
    ],
    { duration: 600, easing: EASE }
  );

  requestAnimationFrame(() => {
    if (stage.classList.contains('is-leaving')) return;
    if (stacked) {
      panel.style.transition = 'opacity 380ms ease 200ms';
      panel.style.opacity = '1';
      return;
    }
    visual.style.transition = `flex-basis 640ms ${EASE}`;
    panel.style.transition = `flex-basis 640ms ${EASE}, opacity 380ms ease 230ms`;
    visual.style.flexBasis = `${share}%`;
    panel.style.flexBasis = `${100 - share}%`;
    panel.style.opacity = '1';
  });

  Promise.allSettled([flip.finished]).then(() => {});
  enterTimer = setTimeout(() => {
    enterTimer = null;
    if (stage.classList.contains('is-leaving')) return;
    clearEnteringState(stage);
    panel.style.removeProperty('overflow');
  }, 680);
}

export function openShelfView(slotValue) {
  const slot = slotNumber(slotValue);
  if (slot === null || closing || state.shelfSlot !== null) return;
  const tile = document.querySelector(`#view .shelf-tile[data-shelf-slot="${slot}"]`);
  const shelf = tile?.closest('.placeholder-shelf--slots');
  if (!tile || !shelf) return;

  const from = plainRect(tile.getBoundingClientRect());
  const shelfRect = plainRect(shelf.getBoundingClientRect());
  const reduced = prefersReducedMotion();
  if (!reduced) {
    playSiblingGhost(shelf, slot, shelfRect);
    playSelectNumeral(slot);
  }

  const origin = state.route === 'home' ? 'home' : 'library';
  state.shelfSlot = slot;
  state.shelfOrigin = origin;
  state.shelfQuery = '';
  state.shelfReturn = null;
  history.pushState(null, '', `#/${origin}?shelf=${slot}`);
  window.scrollTo(0, 0);
  renderView();

  const stage = document.querySelector('#view .shelf-stage');
  if (!stage) return;
  if (!reduced) playStageEnter(stage, from);
  stage.querySelector('.shelf-back-btn')?.focus({ preventScroll: true });
}

/* ------------------------------------------------------------------ */
/* Back / Esc: collapse into the clicked column, then raise siblings   */
/* ------------------------------------------------------------------ */

function playReturnToShelf() {
  const info = state.shelfReturn;
  state.shelfReturn = null;
  if (!info) return;
  const tile = document.querySelector(`#view .shelf-tile[data-shelf-slot="${info.slot}"]`);
  const shelf = tile?.closest('.placeholder-shelf--slots');
  if (!tile || !shelf) return;

  if (!info.reduced && info.from) {
    shelf.classList.add('is-returning');
    tile.classList.add('is-returning-tile');
    const target = plainRect(tile.getBoundingClientRect());
    const dx = info.from.left - target.left;
    const dy = info.from.top - target.top;
    const sx = info.from.width / Math.max(1, target.width);
    const sy = info.from.height / Math.max(1, target.height);
    const tileAnimation = tile.animate(
      [
        { transformOrigin: 'top left', transform: `translate(${dx}px, ${dy}px) scale(${sx}, ${sy})` },
        { transformOrigin: 'top left', transform: 'translate(0, 0) scale(1, 1)' },
      ],
      { duration: 480, easing: EASE }
    );
    const siblings = Array.from(shelf.querySelectorAll('.shelf-tile')).filter((element) => element !== tile);
    const siblingAnimations = siblings.map((element, index) =>
      element.animate(
        [
          { opacity: 0, transform: 'translateY(44px)' },
          { opacity: 1, transform: 'translateY(0)' },
        ],
        {
          duration: 520,
          delay: 150 + index * 55,
          easing: EASE,
          fill: 'backwards',
        }
      )
    );
    Promise.allSettled([tileAnimation.finished, ...siblingAnimations.map((animation) => animation.finished)]).then(
      () => {
        shelf.classList.remove('is-returning');
        tile.classList.remove('is-returning-tile');
      }
    );
  }

  tile.querySelector('[data-shelf-open]')?.focus({ preventScroll: true });
}

export function closeShelfView() {
  if (state.shelfSlot === null || closing) return;
  const slot = state.shelfSlot;
  const stage = document.querySelector('#view .shelf-stage');
  const visual = stage?.querySelector('.shelf-stage-visual');
  const reduced = prefersReducedMotion();
  const from = visual ? plainRect(visual.getBoundingClientRect()) : null;
  clearEnteringState(stage);

  state.shelfSlot = null;
  state.shelfQuery = '';
  state.shelfReturn = { slot, from, reduced };
  history.replaceState(null, '', `#/${state.shelfOrigin === 'home' ? 'home' : 'library'}`);
  window.scrollTo(0, 0);

  const animateOut = Boolean(stage) && !reduced;
  if (animateOut) {
    closing = true;
    stage.classList.add('is-leaving');
    window.setTimeout(() => {
      renderView();
      playReturnToShelf();
      window.setTimeout(() => {
        closing = false;
      }, 620);
    }, 150);
  } else {
    renderView();
    playReturnToShelf();
  }
}

export function isShelfViewOpen() {
  return state.shelfSlot !== null;
}
