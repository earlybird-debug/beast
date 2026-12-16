/* First-launch welcome and the Help > Welcome page. */

import { state, api, openBaseModal, markSettingsWrite, showToast, normalizeAppSettings } from './core.js';
import { icon } from './utils.js';

const WELCOME_INTRO =
  "beast is a work-in-progress, fully customizable hub for everything in and around your PC workflow. It's built with Tauri, with a focus on speed and efficiency. In the mean time, it's a place to collect links, images, files, set reminders, go through emails, write down thoughts on a whim until you need them. Eventually, I intend to shape it for many more features like image surfing (like Pinterest) (but its honestly a lot of work), managing your agents, etc. if you have a pre 0.3.0 build you are likely a tester and thank u";

const WELCOME_NOTE_LEAD =
  "theres still more coming beast is kind of taking shape as i brainstorm and feel like working so ill keep adding new features over time. sound effects aren't really my thing ";
const WELCOME_NOTE_END = " so ill figure those out later";

export function openOnboarding({ trigger = null, firstRun = false } = {}) {
  let seenMarked = false;
  const html = `<section class="modal sheet-modal onboarding-modal welcome-modal" role="dialog" aria-modal="true" aria-labelledby="onboarding-title">
    <header class="welcome-head">
      <p class="eyebrow">WELCOME</p>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close welcome">${icon('close', 18)}</button>
    </header>
    <div class="sheet-body welcome-body">
      <div class="welcome-art" aria-hidden="true">
        <span class="welcome-symbol"></span>
        <span class="welcome-art-glow"></span>
      </div>
      <div class="welcome-copy">
        <h2 class="sheet-title welcome-title" id="onboarding-title">Welcome to beast.</h2>
        <p class="welcome-intro">${WELCOME_INTRO}</p>
        <p class="welcome-note">${WELCOME_NOTE_LEAD}<strong>yet</strong>${WELCOME_NOTE_END}</p>
      </div>
    </div>
    <footer class="sheet-foot welcome-foot">
      <p class="foot-note">${firstRun ? 'First look' : 'Help'} <span class="eyebrow-slash">/</span> Made for this PC</p>
      <button type="button" class="btn btn-accent" id="onboarding-close">Close</button>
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
      layer.querySelector('#onboarding-close')?.addEventListener('click', () => {
        if (!state.modal?.busy) {
          const close = layer.querySelector('[data-close-modal]');
          close?.click();
        }
      }, { signal });
    },
  });
}

export function maybeShowOnboarding() {
  if (state.library.settings?.onboardingSeen === true) return false;
  openOnboarding({ firstRun: true });
  return true;
}
