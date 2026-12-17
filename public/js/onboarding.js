/* First-launch welcome and Help pages: page 1 keeps the Welcome design, pages 2–6 explain the rest of beast. */

import { state, api, openBaseModal, markSettingsWrite, showToast, normalizeAppSettings } from './core.js';
import { icon } from './utils.js';

const WELCOME_INTRO =
  "beast is a work-in-progress, fully customizable hub for everything in and around your PC workflow. It's built with Tauri, with a focus on speed and efficiency. In the mean time, it's a place to collect links, images, files, set reminders, go through emails, write down thoughts on a whim until you need them. Eventually, I intend to shape it for many more features like image surfing (like Pinterest) (but its honestly a lot of work), managing your agents, etc. if you have a pre 0.3.0 build you are likely a tester and thank u";

const WELCOME_NOTE_LEAD =
  "theres still more coming beast is kind of taking shape as i brainstorm and feel like working so ill keep adding new features over time. sound effects aren't really my thing ";
const WELCOME_NOTE_END = " so ill figure those out later";

const HELP_PAGES = [
  {
    id: 'welcome',
    label: 'Welcome',
    eyebrow: 'WELCOME',
    title: 'Welcome to beast.',
  },
  {
    id: 'capture',
    label: 'Capture',
    eyebrow: '01 / CAPTURE',
    title: 'Save it first. Sort it out later.',
    text: 'Capture keeps the moment from getting away. Save a link, an image, or a passing thought, then decide where it belongs when you have a minute.',
    points: [
      'Press <strong>Capture</strong> or <kbd>C</kbd> to add a link, image, or thought.',
      'Paste a link or drop in an image — beast makes a local copy when you save it.',
      'Quick capture (<kbd>Ctrl</kbd>+<kbd>Alt</kbd>+<kbd>C</kbd>) works from anywhere in the desktop app.',
      'New captures wait in your Inbox until you mark them reviewed.',
    ],
    icon: 'plus',
  },
  {
    id: 'shelves',
    label: 'Opening shelves',
    eyebrow: '02 / OPENING SHELVES',
    title: 'Your shelves open your collections.',
    text: 'Home starts with five shelf tiles. Each shelf can have its own image, title, subtitle, and a collection it opens — so the things you use most are always one click away.',
    points: [
      'Choose images and collections in <strong>Settings → Opening shelves</strong>.',
      'Use <strong>Adjust cover</strong> to frame any shelf or collection image. The original file is never changed.',
      'Drag the shelf edge to change its height, or the splitter in a shelf view to change the image width.',
      'A shelf with no image still works — it shows a calm neutral panel.',
    ],
    icon: 'image',
  },
  {
    id: 'inbox-library',
    label: 'Inbox & Library',
    eyebrow: '03 / INBOX & LIBRARY',
    title: 'A quiet place to look things over.',
    text: 'The Inbox holds new captures until you have had a look. The Library is everything you have saved: search it, filter it, or browse by collection.',
    points: [
      'Open any card to edit its title, note, tags, collection, date, and cover.',
      'In the Inbox, use <kbd>J</kbd>/<kbd>K</kbd> to move, <kbd>X</kbd> to select, and <kbd>R</kbd> to mark reviewed.',
      'Collections group related items. Deleting a collection never deletes its items.',
      'Use <strong>Adjust cover</strong> in the item view to choose which part of an image shows on its card.',
    ],
    icon: 'inbox',
  },
  {
    id: 'games-apps',
    label: 'Games & Apps',
    eyebrow: '04 / GAMES & APPS',
    title: 'Keep games, apps, and projects close.',
    text: 'Games & Apps is a local shortcut catalog. Add entries yourself or scan limited common install locations, then launch them from one place.',
    points: [
      'Find installed games searches common, limited places on this PC — it never scans your whole drive.',
      'Cover art, favorites, Beast playtime, and remembering the last launch stay on this device.',
      'Optional Steam stats use your own API key, stored only in Windows Credential Manager.',
      'Open a game workspace to gather its captures, apps, folders, and next steps in one project.',
    ],
    icon: 'gamepad',
  },
  {
    id: 'make-it-yours',
    label: 'Make it yours',
    eyebrow: '05 / MAKE IT YOURS',
    title: 'Shape beast around your day.',
    text: 'Settings holds the layout, type, shortcuts, and modules. The Pages menu keeps every section close without crowding the top bar.',
    points: [
      'Open the <strong>Pages</strong> menu from the beast logo to see every section, counts, and the page you are on.',
      'In <strong>Settings → Modules &amp; Home panels</strong>, drag pages or use the arrows to reorder navigation. Hide optional modules without losing their data.',
      'Pick label fonts, accent colour, motion, tray behavior, and keyboard shortcuts in Settings.',
      'Back up or restore your library in <strong>Settings → Data &amp; backup</strong>; open this Help tour again any time from the top bar.',
    ],
    icon: 'settings',
  },
];

const TOTAL_PAGES = HELP_PAGES.length;

function pageMarkup(index, firstRun) {
  if (index === 0) {
    return `<div class="sheet-body welcome-body">
      <div class="welcome-art" aria-hidden="true">
        <span class="welcome-symbol"></span>
        <span class="welcome-art-glow"></span>
      </div>
      <div class="welcome-copy">
        <h2 class="sheet-title welcome-title" id="onboarding-title">Welcome to beast.</h2>
        <p class="welcome-intro">${WELCOME_INTRO}</p>
        <p class="welcome-note">${WELCOME_NOTE_LEAD}<strong>yet</strong>${WELCOME_NOTE_END}</p>
      </div>
    </div>`;
  }
  const page = HELP_PAGES[index];
  return `<div class="sheet-body onboarding-step">
    <div class="onboarding-art" aria-hidden="true">
      <span class="onboarding-art-no">${String(index + 1).padStart(2, '0')}</span>
      <span class="onboarding-art-icon">${icon(page.icon, 42)}</span>
      <span class="onboarding-art-line"></span>
    </div>
    <div class="onboarding-copy">
      <p class="eyebrow">${page.eyebrow}</p>
      <h2 class="sheet-title onboarding-title" id="onboarding-title">${page.title}</h2>
      <p class="onboarding-text">${page.text}</p>
      <ul class="onboarding-points">${page.points.map((point) => `<li>${point}</li>`).join('')}</ul>
    </div>
  </div>`;
}

export function openOnboarding({ trigger = null, firstRun = false, startPage = 0 } = {}) {
  let seenMarked = false;
  let pageIndex = Number.isInteger(startPage) ? Math.min(TOTAL_PAGES - 1, Math.max(0, startPage)) : 0;

  const dotsMarkup = HELP_PAGES.map(
    (page, index) =>
      `<button type="button" class="onboarding-dot" data-onboarding-dot="${index}" aria-label="Page ${index + 1}: ${page.label}" aria-current="false"></button>`
  ).join('');

  const html = `<section class="modal sheet-modal onboarding-modal welcome-modal" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
    <header class="welcome-head">
      <div class="onboarding-head-copy">
        <p class="eyebrow" id="onboarding-eyebrow">WELCOME</p>
        <p class="onboarding-count" id="onboarding-count">Step 1 of ${TOTAL_PAGES}</p>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close help">${icon('close', 18)}</button>
    </header>
    <div class="onboarding-page" id="onboarding-page" aria-live="polite"></div>
    <footer class="sheet-foot welcome-foot onboarding-foot">
      <div class="onboarding-foot-left">
        <button type="button" class="btn btn-quiet btn-small" id="onboarding-skip">${firstRun ? 'Skip welcome' : 'Close help'}</button>
      </div>
      <div class="onboarding-dots" role="group" aria-label="Help pages">${dotsMarkup}</div>
      <div class="foot-actions onboarding-nav-actions">
        <button type="button" class="btn btn-outline btn-small" id="onboarding-back">${icon('arrowLeft', 14)}<span>Back</span></button>
        <button type="button" class="btn btn-accent btn-small" id="onboarding-next"><span>Next</span>${icon('arrowRight', 14)}</button>
        <button type="button" class="btn btn-accent btn-small" id="onboarding-close">Close</button>
      </div>
    </footer>
  </section>`;

  const markSeen = () => {
    if (seenMarked) return;
    seenMarked = true;
    if (state.library.settings?.onboardingSeen === true) return;
    state.library.settings = normalizeAppSettings({ ...state.library.settings, onboardingSeen: true });
    markSettingsWrite();
    api('/api/settings', { method: 'PATCH', body: { onboardingSeen: true } }).catch(() => {
      showToast('The welcome preference could not be saved. It may show again next time.', { duration: 6000 });
    });
  };

  openBaseModal({
    kind: 'onboarding',
    html,
    trigger: trigger || document.querySelector('.top-help-btn') || document.querySelector('#main'),
    initialFocus: '#onboarding-close',
    onClose: markSeen,
    onReady: (layer, signal) => {
      const pageHost = layer.querySelector('#onboarding-page');
      const eyebrow = layer.querySelector('#onboarding-eyebrow');
      const count = layer.querySelector('#onboarding-count');
      const skipButton = layer.querySelector('#onboarding-skip');
      const backButton = layer.querySelector('#onboarding-back');
      const nextButton = layer.querySelector('#onboarding-next');
      const closeButton = layer.querySelector('#onboarding-close');
      const dots = Array.from(layer.querySelectorAll('[data-onboarding-dot]'));

      const renderPage = () => {
        const page = HELP_PAGES[pageIndex];
        pageHost.innerHTML = pageMarkup(pageIndex, firstRun);
        eyebrow.textContent = pageIndex === 0 ? 'WELCOME' : 'HELP';
        count.textContent = `Step ${pageIndex + 1} of ${TOTAL_PAGES}`;
        dots.forEach((dot, index) => {
          const active = index === pageIndex;
          dot.classList.toggle('is-active', active);
          dot.setAttribute('aria-current', active ? 'step' : 'false');
        });
        backButton.hidden = pageIndex === 0;
        nextButton.hidden = pageIndex === TOTAL_PAGES - 1;
        closeButton.classList.toggle('btn-accent', pageIndex === TOTAL_PAGES - 1);
        closeButton.classList.toggle('btn-outline', pageIndex !== TOTAL_PAGES - 1);
        skipButton.hidden = pageIndex === TOTAL_PAGES - 1;
        pageHost.scrollTop = 0;
      };

      const goTo = (index) => {
        const next = Math.min(TOTAL_PAGES - 1, Math.max(0, index));
        if (next === pageIndex) return;
        pageIndex = next;
        renderPage();
      };

      layer.querySelector('#onboarding-close')?.addEventListener(
        'click',
        () => {
          if (!state.modal?.busy) {
            const close = layer.querySelector('[data-close-modal]');
            close?.click();
          }
        },
        { signal }
      );
      skipButton.addEventListener(
        'click',
        () => {
          if (!state.modal?.busy) layer.querySelector('[data-close-modal]')?.click();
        },
        { signal }
      );
      backButton.addEventListener('click', () => goTo(pageIndex - 1), { signal });
      nextButton.addEventListener('click', () => goTo(pageIndex + 1), { signal });
      dots.forEach((dot) => {
        dot.addEventListener('click', () => goTo(Number(dot.dataset.onboardingDot)), { signal });
      });
      layer.addEventListener(
        'keydown',
        (event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          if (event.target instanceof Element && event.target.closest('input, textarea, select')) return;
          event.preventDefault();
          goTo(pageIndex + (event.key === 'ArrowRight' ? 1 : -1));
        },
        { signal }
      );

      renderPage();
    },
  });
}

export function maybeShowOnboarding() {
  if (state.library.settings?.onboardingSeen === true) return false;
  openOnboarding({ firstRun: true });
  return true;
}
