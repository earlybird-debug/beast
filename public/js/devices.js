/* Devices & Peripherals: read-only device scan, Windows audio controls, audio profiles, and honest support routes. */

import {
  state,
  api,
  openConfirm,
  showToast,
  isDesktop,
  invokeTauri,
} from './core.js';
import { esc, icon } from './utils.js';
import {
  ensureHub,
  createDeviceProfile,
  deleteDeviceProfile,
  formatRelative,
} from './hub.js';

const CAP = {
  direct: 'Direct control',
  status: 'Status only',
  software: 'Requires manufacturer software',
  unsupported: 'Unsupported',
};

const APP_LINKS = {
  ghub: {
    name: 'Logitech G HUB',
    url: 'https://www.logitechg.com/ghub',
  },
  synapse: {
    name: 'Razer Synapse',
    url: 'https://www.razer.com/synapse-3',
  },
  wootility: {
    name: 'Wootility',
    url: 'https://wooting.io/wootility',
  },
};

const LINKS = {
  truthearDownloads: { url: 'https://truthear.com/download', label: 'TRUTHEAR downloads' },
  truthearShio: { url: 'https://truthear.com/products/shio', label: 'TRUTHEAR SHIO page' },
  epomakerHub: { url: 'https://hub.epomaker.com/', label: 'EPOMAKER Hub' },
  epomakerVia: { url: 'https://usevia.app/', label: 'VIA configurator' },
  epomakerGuides: { url: 'https://epomaker.com/blogs/software', label: 'EPOMAKER software guides' },
  aulaToolkit: { url: 'https://github.com/livvaa/AulaToolkit', label: 'View AULA Toolkit' },
  openRazerWin: { url: 'https://github.com/Ar4ikov/openrazer-win', label: 'OpenRazer for Windows' },
};

const appStatus = {
  loaded: false,
  supported: false,
  installed: { ghub: false, synapse: false, wootility: false },
};
let appStatusPromise = null;
let loadPromise = null;
let mountController = null;

const sessionState = {
  items: [],
  loaded: false,
  supported: true,
  error: '',
  loading: false,
};

const profileShortcutState = {
  loaded: false,
  supported: true,
  shortcut: '',
  profileId: '',
  profileName: '',
  available: false,
  error: '',
};

function rerender() {
  window.dispatchEvent(new CustomEvent('beast:re-render'));
}

function triggerLoad() {
  if (loadPromise) return;
  loadPromise = Promise.all([
    ensureHub(),
    loadAudioDevices(),
    loadAudioSessions(),
    loadProfileShortcutStatus(),
    loadPeripherals(),
    loadManufacturerApps(),
  ])
    .catch(() => {})
    .then(() => {
      loadPromise = null;
      rerender();
    });
}

async function loadManufacturerApps() {
  if (appStatus.loaded) return appStatus;
  if (appStatusPromise) return appStatusPromise;
  if (!isDesktop()) {
    appStatus.loaded = true;
    appStatus.supported = false;
    return appStatus;
  }
  appStatusPromise = invokeTauri('manufacturer_app_status')
    .then((result) => {
      appStatus.loaded = true;
      appStatus.supported = true;
      appStatus.installed = {
        ghub: Boolean(result?.ghub),
        synapse: Boolean(result?.synapse),
        wootility: Boolean(result?.wootility),
      };
    })
    .catch(() => {
      appStatus.loaded = true;
      appStatus.supported = false;
    })
    .finally(() => {
      appStatusPromise = null;
    });
  return appStatusPromise;
}

export async function loadAudioDevices() {
  if (!isDesktop()) {
    state.audio = {
      devices: [],
      loaded: true,
      error: 'Volume, mute, and profile restore work in the beast desktop app. This browser page still lists devices and saves nothing to hardware.',
      supported: false,
    };
    return state.audio;
  }
  try {
    const devices = await invokeTauri('audio_list_devices');
    state.audio = {
      devices: Array.isArray(devices) ? devices : [],
      loaded: true,
      error: '',
      supported: true,
    };
  } catch (error) {
    const message = typeof error === 'string' ? error : error?.message || 'Windows audio devices could not be read.';
    state.audio = { devices: [], loaded: true, error: message, supported: false };
  }
  return state.audio;
}

export async function loadAudioSessions() {
  if (!isDesktop()) {
    sessionState.items = [];
    sessionState.loaded = true;
    sessionState.loading = false;
    sessionState.supported = false;
    sessionState.error = 'Per-app volume works in the beast desktop app. This browser page does not change app audio.';
    return sessionState;
  }
  sessionState.loading = true;
  try {
    const sessions = await invokeTauri('audio_list_sessions');
    sessionState.items = Array.isArray(sessions) ? sessions : [];
    sessionState.loaded = true;
    sessionState.supported = true;
    sessionState.error = '';
  } catch (error) {
    const message = typeof error === 'string' ? error : error?.message || 'App audio sessions could not be read.';
    sessionState.items = [];
    sessionState.loaded = true;
    sessionState.supported = false;
    sessionState.error = message;
  } finally {
    sessionState.loading = false;
  }
  return sessionState;
}

async function loadProfileShortcutStatus() {
  if (!isDesktop()) {
    profileShortcutState.loaded = true;
    profileShortcutState.supported = false;
    profileShortcutState.shortcut = '';
    profileShortcutState.profileId = '';
    profileShortcutState.profileName = '';
    profileShortcutState.available = false;
    profileShortcutState.error = 'Audio profile shortcuts work in the beast desktop app.';
    return profileShortcutState;
  }
  try {
    const status = await invokeTauri('audio_profile_shortcut_status');
    profileShortcutState.loaded = true;
    profileShortcutState.supported = true;
    profileShortcutState.shortcut = typeof status?.shortcut === 'string' ? status.shortcut : '';
    profileShortcutState.profileId = typeof status?.profileId === 'string' ? status.profileId : '';
    profileShortcutState.profileName = typeof status?.profileName === 'string' ? status.profileName : '';
    profileShortcutState.available = Boolean(status?.available);
    profileShortcutState.error = '';
  } catch (error) {
    const message = typeof error === 'string' ? error : error?.message || 'Audio profile shortcuts could not be read.';
    profileShortcutState.loaded = true;
    profileShortcutState.supported = false;
    profileShortcutState.shortcut = '';
    profileShortcutState.profileId = '';
    profileShortcutState.profileName = '';
    profileShortcutState.available = false;
    profileShortcutState.error = message;
  }
  return profileShortcutState;
}

export async function loadPeripherals({ refresh = false } = {}) {
  try {
    const data = await api(`/api/devices${refresh ? '?refresh=1' : ''}`);
    state.peripherals = {
      devices: Array.isArray(data.devices) ? data.devices : [],
      loaded: true,
      error: data.error || '',
      supported: data.supported !== false,
      message: data.message || '',
    };
  } catch (error) {
    state.peripherals = {
      devices: [],
      loaded: true,
      error: error?.message || 'Windows did not return the connected device list.',
      supported: true,
      message: '',
    };
  }
  return state.peripherals;
}

/* ------------------------------------------------------------------ */
/* Support rules: exact model + connection type                        */
/* ------------------------------------------------------------------ */

function connectionKind(device) {
  const connection = String(device.connection || '').toLowerCase();
  if (connection.includes('bluetooth')) return 'bluetooth';
  if (connection.includes('receiver') || connection.includes('2.4') || connection.includes('dongle')) return 'wireless';
  if (connection.includes('usb')) return 'usb';
  return 'unknown';
}

function connectionLabel(device) {
  const connection = device.connection || 'Unknown';
  return connection === 'USB wireless receiver' ? 'USB wireless receiver (2.4 GHz dongle)' : connection;
}

function isGenericInterfaceName(name) {
  const value = String(name || '').trim().toLowerCase();
  return /^(hid[- ]compliant|usb input device|usb composite device|hid keyboard device|hid-compliant keyboard|hid-compliant mouse|hid-compliant system controller|hid-compliant consumer control device|consumer control device|wireless controller|bluetooth low energy generic attribute|generic usb hub|usb audio device)/i.test(
    value
  ) || !value;
}

function connectionPhrase(device) {
  const kind = connectionKind(device);
  if (kind === 'bluetooth') return 'over Bluetooth';
  if (kind === 'wireless') return 'through a USB wireless receiver (2.4 GHz)';
  if (kind === 'usb') return 'over USB';
  return 'with an unknown connection type';
}

const settingsAction = (page = 'devices') => ({
  kind: 'settings',
  page,
  label: page === 'sound' ? 'Windows Sound settings' : 'Windows device settings',
});
const appAction = (app) => ({ kind: 'app', app });
const urlAction = (link) => ({ kind: 'url', url: link.url, label: link.label });

function unknownVendorInfo(device) {
  const manufacturer = String(device.manufacturer || '').trim();
  return {
    brand: manufacturer || 'Unknown vendor',
    model: device.name || 'Device',
    capability: CAP.status,
    summary: 'Windows exposes the device name, connection type, and status only. beast does not send hardware commands or install input hooks.',
    note: 'No documented direct control interface is known for this exact device and connection in beast. Use the manufacturer software if it provides one, or Windows device settings to check the device.',
    actions: [settingsAction('devices')],
  };
}

/**
 * Resolve a truthful support state for a peripheral using exact name, vendor/product ID, and connection.
 * Direct control is only claimed where beast has a Windows API path (audio endpoints, handled separately).
 */
function classifyPeripheral(device) {
  const name = String(device.name || '').trim();
  const nameL = name.toLowerCase();
  const manufacturer = String(device.manufacturer || '').trim();
  const mfrL = manufacturer.toLowerCase();
  const vid = String(device.vendorId || '').toLowerCase();
  const pid = String(device.productId || '').toLowerCase();
  const kind = connectionKind(device);
  const generic = isGenericInterfaceName(name);

  /* Blue Yeti / Logitech */
  const isYeti = /yeti/.test(nameL) && (/blue/.test(nameL) || /blue/.test(mfrL) || vid === '046d' || /logitech/.test(mfrL));
  if (isYeti) {
    const modelMatch = name.match(/blue\s+microphones\s+(.+)|blue\s+(.+)|yeti\s*(nano|x|pro|studio|ice)?/i);
    const model = (modelMatch?.[1] || modelMatch?.[2] || modelMatch?.[0] || 'Blue Yeti').replace(/\s+/g, ' ').trim();
    if (kind !== 'usb') {
      return {
        brand: 'Blue / Logitech',
        model,
        capability: CAP.status,
        summary: 'This Blue Yeti entry is not connected by USB, so beast cannot confirm a Windows microphone control route for it.',
        note: 'Blue Yeti microphones connect by USB. When the microphone’s recording endpoint is active, Windows controls input volume and mute directly. Blue VO!CE and G HUB audio profiles have no documented local API, SDK, or URI for beast to call.',
        actions: [appAction('ghub'), settingsAction('sound')],
      };
    }
    return {
      brand: 'Blue / Logitech',
      model,
      capability: CAP.software,
      summary: 'Use Windows audio controls for microphone selection, mute, and input volume. Blue VO!CE needs Logitech G HUB on supported Yeti models.',
      note: 'Windows already controls this microphone’s input volume and mute through its recording endpoint (see Audio devices). Blue VO!CE, EQ presets, and G HUB audio profiles have no documented local API, SDK, or URI that beast can use, and beast does not click or automate G HUB windows. Open Logitech G HUB for Blue VO!CE on supported Yeti models, or use Windows Sound settings for the microphone.',
      actions: [appAction('ghub'), settingsAction('sound')],
    };
  }

  /* TRUTHEAR: SHIO USB DAC vs passive wired IEMs */
  const isShio = /\bshio\b/.test(nameL) || (/truthear/.test(nameL) && /\b(dac|usb|audio)\b/.test(nameL));
  if (isShio) {
    const canControlEndpoint = kind === 'usb' || kind === 'wireless';
    return {
      brand: 'TRUTHEAR',
      model: 'SHIO USB DAC',
      capability: canControlEndpoint ? CAP.direct : CAP.status,
      summary: 'Windows playback volume and mute work directly through the SHIO audio endpoint. Extra DAC settings have no documented live interface in beast.',
      note: 'Direct control is limited to the standard Windows playback endpoint for this DAC (volume and mute, listed under Audio devices). TRUTHEAR publishes Windows driver and firmware packages on its official download center; beast does not install drivers, flash firmware, or send vendor commands, and nothing is flashed automatically. Use the official download page for your exact hardware revision.',
      actions: [urlAction(LINKS.truthearDownloads), settingsAction('sound')],
    };
  }
  const isTruthear = /truthear/.test(nameL) || /truthear/.test(mfrL);
  if (isTruthear) {
    return {
      brand: 'TRUTHEAR',
      model: generic ? 'Model not reported by Windows' : name.replace(/^truthear\s+/i, ''),
      capability: CAP.status,
      summary: 'TRUTHEAR wired IEMs have no software control interface. Adjust volume on the connected playback device.',
      note: 'Passive wired IEMs do not expose lighting, EQ, or firmware controls. If this entry belongs to a TRUTHEAR USB product such as the SHIO DAC, use Windows playback volume and mute for its audio endpoint. TRUTHEAR driver and firmware packages live on the official download center; beast never flashes firmware automatically.',
      actions: [urlAction(LINKS.truthearDownloads), settingsAction('sound')],
    };
  }

  /* EPOMAKER keyboards: model + connection determines the configurator route */
  const isEpomaker = /\bepomaker\b/.test(nameL) || /\bepomaker\b/.test(mfrL);
  if (isEpomaker) {
    const model = generic ? 'Model not reported by Windows' : name.replace(/^epomaker\s+/i, '').trim();
    const baseNote =
      'EPOMAKER boards do not all use the same firmware or configurator. Use EPOMAKER Hub or VIA only if EPOMAKER publishes the matching model definition; some boards need a VIA JSON file loaded manually. beast does not send keyboard commands, inspect vendor configuration files, or assume VIA/QMK support for an unknown model.';
    const actions = [urlAction(LINKS.epomakerHub), urlAction(LINKS.epomakerVia), settingsAction('devices')];
    if (kind === 'bluetooth') {
      return {
        brand: 'EPOMAKER',
        model,
        capability: CAP.unsupported,
        summary: 'No documented VIA, QMK, or EPOMAKER Hub configuration path exists for this keyboard over Bluetooth. Connect by USB cable to configure it.',
        note: `${baseNote} Bluetooth is documented for typing only on EPOMAKER keyboards; configuration through Hub or VIA is not documented over Bluetooth.`,
        actions: [urlAction(LINKS.epomakerGuides), settingsAction('devices')],
      };
    }
    if (kind === 'usb' || kind === 'wireless') {
      return {
        brand: 'EPOMAKER',
        model,
        capability: CAP.software,
        summary: `Configure this ${model === 'Model not reported by Windows' ? 'EPOMAKER keyboard' : model} through EPOMAKER Hub or VIA with the model’s official definition${kind === 'wireless' ? ' if the 2.4 GHz mode is supported' : ''}.`,
        note: `${baseNote} ${kind === 'wireless' ? 'Some EPOMAKER 2.4 GHz models have VIA JSON definitions, but support varies by model and firmware revision. If the 2.4 GHz mode is not recognized, connect by USB cable.' : 'Wired USB is the documented configuration connection; check EPOMAKER’s software guides for the exact model before loading a VIA JSON definition.'}`,
        actions,
      };
    }
    return {
      brand: 'EPOMAKER',
      model,
      capability: CAP.status,
      summary: 'Windows did not report whether this EPOMAKER keyboard is wired, 2.4 GHz, or Bluetooth, so beast cannot choose a configurator route.',
      note: `${baseNote} Check the connection type in Windows settings, then connect by USB cable for configuration.`,
      actions,
    };
  }

  /* Razer */
  if (vid === '1532' || /\brazer\b/.test(nameL) || /\brazer\b/.test(mfrL)) {
    if (!generic) {
      const model = name.replace(/^razer\s+/i, '').trim();
      return {
        brand: 'Razer',
        model,
        capability: CAP.software,
        summary: `${model} identified ${connectionPhrase(device)}. Lighting, DPI, polling rate, and profiles need Razer Synapse; beast shows status only.`,
        note: 'beast does not bundle Razer Synapse or vendor tools and does not send unreviewed hardware commands. OpenRazer for Windows (GPL-2.0-or-later, not bundled) is a separate community user-space HID project with its own model list; verify exact model support before using it. Its installed state is not checked by beast.',
        actions: [appAction('synapse'), settingsAction('devices')],
      };
    }
    return {
      brand: 'Razer',
      model: 'Generic Windows interface',
      capability: CAP.status,
      summary: `Windows lists this generic HID interface for Razer hardware (vendor ${vid || 'unknown'}). beast cannot confirm the exact model from this entry.`,
      note: 'Lighting, DPI, polling rate, and profiles need Razer Synapse for supported devices, or a separate community adapter such as OpenRazer for Windows (GPL-2.0-or-later, not bundled). beast only shows what Windows reports, does not inspect Synapse files, and never sends unreviewed hardware commands.',
      actions: [appAction('synapse'), settingsAction('devices')],
    };
  }

  /* Logitech G / other Logitech devices (Blue Yeti handled above) */
  if (vid === '046d' || /logitech/.test(nameL) || /logitech/.test(mfrL)) {
    if (!generic) {
      const model = name.replace(/^logitech\s+/i, '').trim();
      const isG = /\bg\b|g\s?(pro|502|304|305|102|203|403|513|915|733|435|840|309|403)/i.test(name);
      return {
        brand: 'Logitech',
        model,
        capability: CAP.software,
        summary: `${model} identified ${connectionPhrase(device)}. ${isG ? 'Lighting, DPI, buttons, and profiles need Logitech G HUB' : 'Device-specific buttons and settings need the matching Logitech app (G HUB for G-series)'}; beast shows status only.`,
        note: 'The Logitech G developer SDK is proprietary and covers lighting and input for selected G-series devices only; it does not expose audio or Blue VO!CE settings. Solaar supports some Logitech HID++ receivers on Linux only. beast does not bundle these tools, inspect Logitech configuration files, or send unreviewed hardware commands.',
        actions: [appAction('ghub'), settingsAction('devices')],
      };
    }
    return {
      brand: 'Logitech',
      model: 'Generic Windows interface',
      capability: CAP.status,
      summary: `Windows lists this generic interface for Logitech hardware (vendor ${vid || 'unknown'}). beast cannot confirm the exact model from this entry.`,
      note: 'Full lighting, DPI, and profile control for supported Logitech devices needs Logitech G HUB (or the matching Logitech app). beast shows status only, does not inspect vendor files, and never sends unreviewed hardware commands.',
      actions: [appAction('ghub'), settingsAction('devices')],
    };
  }

  /* Wooting */
  if (vid === '31e3' || /wooting/.test(nameL) || /wooting/.test(mfrL)) {
    const model = generic ? 'Model not reported by Windows' : name.replace(/^wooting\s+/i, '').trim();
    if (kind === 'bluetooth') {
      return {
        brand: 'Wooting',
        model,
        capability: CAP.status,
        summary: 'No documented Bluetooth configuration path is known for Wooting keyboards. Use Wootility over a wired USB connection.',
        note: 'Wootility is required for Wooting lighting, actuation, DPI, and profiles. The Wooting Analog SDK (MPL-2.0) reads analog key input only, requires Wootility or the Wooting driver, and does not set lighting or DPI. beast does not bundle it or send keyboard commands.',
        actions: [appAction('wootility'), settingsAction('devices')],
      };
    }
    return {
      brand: 'Wooting',
      model,
      capability: CAP.software,
      summary: `${model === 'Model not reported by Windows' ? 'Wooting keyboard' : model} identified ${connectionPhrase(device)}. Wootility is required for lighting, actuation, and profiles; beast shows status only.`,
      note: 'The Wooting Analog SDK (MPL-2.0) reads analog key input only; it does not set lighting or DPI and requires Wootility or the Wooting driver. beast does not bundle Wootility or the SDK, does not inspect vendor files, and does not send unreviewed hardware commands.',
      actions: [appAction('wootility'), settingsAction('devices')],
    };
  }

  /* AULA / SinoWealth / Sonix */
  if (['258a', '0c45', '1c4f'].includes(vid) || /\baula\b/.test(nameL) || /aula|sinowealth|sonix/.test(mfrL)) {
    const modelMatch = name.match(/\b(f75(?:\s*pro)?|f99|s75(?:\s*pro)?|sc900(?:\s*pro)?|sc390|l99)\b/i);
    const toolkitNote =
      'AULA Toolkit (livvaa/AulaToolkit, GPL-3.0-or-later, not bundled) is an early 0.x community project. Its README lists S75 Pro and SC900 Pro as tested, L99 and SC390 as beta, and F75 as recognized; USB and 2.4 GHz receiver modes are documented, while Bluetooth is status-only. Other models are unverified. beast does not bundle it, inspect its files, or send vendor commands.';
    if (modelMatch && !generic) {
      const model = modelMatch[0].toUpperCase();
      return {
        brand: 'AULA',
        model,
        capability: CAP.software,
        summary: `${model} identified ${connectionPhrase(device)}. beast cannot control it directly; AULA Toolkit is a separate community app for some AULA models.`,
        note: toolkitNote,
        actions: [urlAction(LINKS.aulaToolkit), settingsAction('devices')],
      };
    }
    return {
      brand: 'AULA / SinoWealth',
      model: 'Model not reported by Windows',
      capability: CAP.unsupported,
      summary: `Windows reports only a generic interface (vendor ${vid || 'unknown'}). The exact AULA model cannot be identified, so beast cannot choose a safe control route.`,
      note: toolkitNote,
      actions: [urlAction(LINKS.aulaToolkit), settingsAction('devices')],
    };
  }

  /* Xbox and other Microsoft devices */
  if (/xbox/.test(nameL) || /^microsoft$/i.test(manufacturer) || /^microsoft/.test(mfrL)) {
    return {
      brand: /xbox/.test(nameL) ? 'Xbox / Microsoft' : 'Microsoft',
      model: generic ? 'Model not reported by Windows' : name,
      capability: CAP.status,
      summary: 'Windows reports the device name, connection, and status. beast does not send controller commands or install input hooks.',
      note: 'Xbox and Microsoft HID devices are listed read-only. Use Windows device settings or the Xbox accessories app for firmware and button configuration; beast never flashes firmware or simulates vendor-app clicks.',
      actions: [settingsAction('devices')],
    };
  }

  return unknownVendorInfo(device);
}

function capabilityClass(capability) {
  return capability.toLowerCase().replace(/[^a-z]+/g, '-');
}

/* ------------------------------------------------------------------ */
/* Markup                                                              */
/* ------------------------------------------------------------------ */

function renderActions(actions) {
  return actions
    .map((action) => {
      if (action.kind === 'app') {
        const info = APP_LINKS[action.app];
        if (!info) return '';
        const installed = appStatus.installed?.[action.app];
        const label = installed ? `Open ${info.name}` : `Get ${info.name}`;
        return `<button type="button" class="btn btn-outline btn-small device-action-btn" data-device-open-app="${esc(action.app)}" data-device-fallback-url="${esc(info.url)}">${icon('external', 14)} <span>${esc(label)}</span></button>`;
      }
      if (action.kind === 'url') {
        return `<button type="button" class="btn btn-outline btn-small device-action-btn" data-device-open-url="${esc(action.url)}">${icon('external', 14)} <span>${esc(action.label)}</span></button>`;
      }
      return `<button type="button" class="btn btn-quiet btn-small device-action-btn" data-device-${action.page === 'sound' ? 'sound-' : ''}settings>${icon('settings', 14)} <span>${esc(action.label)}</span></button>`;
    })
    .join('');
}

function audioRouteFor(device) {
  const name = String(device.name || '').toLowerCase();
  if (/yeti/.test(name) && device.direction === 'capture') {
    return {
      text: 'Blue Yeti microphone: Windows input volume and mute work directly. Blue VO!CE needs Logitech G HUB on supported Yeti models.',
      actions: [appAction('ghub')],
    };
  }
  if (/\bshio\b/.test(name) || (/truthear/.test(name) && /\b(dac|usb)\b/.test(name))) {
    return {
      text: 'TRUTHEAR SHIO: Windows playback volume and mute work directly. Extra DAC settings have no documented live interface; firmware is never flashed automatically.',
      actions: [urlAction(LINKS.truthearDownloads)],
    };
  }
  return null;
}

function audioDeviceMarkup(device) {
  const volume = Math.round(Math.max(0, Math.min(1, Number(device.volume) || 0)) * 100);
  const direction = device.direction === 'capture' ? 'Recording' : 'Playback';
  const route = audioRouteFor(device);
  const statusLine = device.muted
    ? 'Muted in Windows. Unmute to hear or record again.'
    : isDesktop()
      ? 'Windows volume and mute work directly on this endpoint.'
      : 'Open the desktop app to change volume or mute. This browser page does not write to hardware.';
  return `<article class="device-card audio-card" data-audio-card="${esc(device.id)}" data-audio-volume-row="${esc(device.id)}">
    <div class="device-card-head">
      <div class="device-title-wrap">
        <span class="device-icon">${icon(device.direction === 'capture' ? 'paste' : 'volume', 18)}</span>
        <div class="device-title-copy">
          <h3>${esc(device.name)}</h3>
          <p class="device-sub">${direction} endpoint</p>
        </div>
      </div>
      <div class="device-badges">${device.isDefault ? '<span class="device-badge device-badge--default">Default</span>' : ''}<span class="capability-badge capability--direct-control">Direct control</span></div>
    </div>
    <div class="audio-controls">
      <div class="audio-volume-row">
        <button type="button" class="audio-mute-btn${device.muted ? ' is-muted' : ''}" data-audio-mute="${esc(device.id)}" aria-label="${device.muted ? `Unmute ${esc(device.name)}` : `Mute ${esc(device.name)}`}" aria-pressed="${device.muted ? 'true' : 'false'}" ${isDesktop() ? '' : 'disabled'}>${icon(device.muted ? 'mute' : 'volume', 17)}</button>
        <input type="range" class="audio-volume" min="0" max="100" step="1" value="${volume}" data-audio-volume="${esc(device.id)}" aria-label="Volume for ${esc(device.name)}" ${isDesktop() ? '' : 'disabled'} />
        <output class="audio-volume-value" data-audio-volume-value="${esc(device.id)}">${volume}%</output>
      </div>
      <p class="device-summary device-summary--audio">${esc(statusLine)}</p>
      ${route
        ? `<div class="audio-route"><p class="field-help">${esc(route.text)}</p><div class="audio-route-actions">${renderActions(route.actions)}</div></div>`
        : ''}
    </div>
    <details class="device-details">
      <summary>Device support details</summary>
      <div class="device-details-body">
        <dl class="device-facts">
          <div><dt>Endpoint</dt><dd>${direction} endpoint</dd></div>
          <div><dt>Control</dt><dd>Windows Core Audio volume and mute only</dd></div>
          <div><dt>Default device</dt><dd>Switch the Windows default in Sound settings; Windows protects that setting</dd></div>
        </dl>
        <p class="device-note-text">Changes apply to this Windows audio endpoint only when you move the slider or press mute${isDesktop() ? '' : ' in the desktop app'}. Default playback or recording device selection opens Windows Sound settings. beast does not flash firmware, install input hooks, or send unreviewed hardware commands.</p>
      </div>
    </details>
  </article>`;
}

function audioMarkup() {
  const audio = state.audio;
  if (!audio.loaded) return `<p class="launcher-loading">Reading Windows audio endpoints…</p>`;
  if (!audio.supported) {
    return `<div class="device-note">${icon('alert', 15)} <span>${esc(audio.error)}</span></div>`;
  }
  if (!audio.devices.length) {
    return `<div class="device-note">${icon('alert', 15)} <span>${audio.error ? esc(audio.error) : 'Windows did not report any active audio playback or recording devices.'}</span></div>`;
  }
  const playback = audio.devices.filter((device) => device.direction !== 'capture');
  const recording = audio.devices.filter((device) => device.direction === 'capture');
  return `${playback.length ? `<h3 class="device-group-title">${icon('volume', 15)} Playback</h3><div class="device-grid">${playback.map(audioDeviceMarkup).join('')}</div>` : ''}
    ${recording.length ? `<h3 class="device-group-title">${icon('paste', 15)} Recording</h3><div class="device-grid">${recording.map(audioDeviceMarkup).join('')}</div>` : ''}
    <div class="device-sound-settings"><p class="field-help">Switching the Windows default playback or recording device uses a protected Windows setting. Open Windows Sound settings to change the default; beast controls volume and mute for each active endpoint.</p><button type="button" class="btn btn-outline btn-small" data-device-sound-settings>${icon('external', 14)} <span>Open Windows Sound settings</span></button></div>`;
}

function appVolumeMarkup() {
  if (!isDesktop()) {
    return `<div class="device-note">${icon('alert', 15)} <span>Per-app volume works in the beast desktop app. This browser page does not change app audio.</span></div>`;
  }
  const refresh = `<div class="app-volume-head"><p class="field-help">Adjust volume and mute for apps using the default playback device. Changes apply only to that app's Windows audio session.</p><button type="button" class="btn btn-outline btn-small" data-audio-sessions-refresh ${sessionState.loading ? 'disabled' : ''}>${icon('refresh', 14)} <span>Refresh app levels</span></button></div>`;
  if (!sessionState.loaded) return `${refresh}<p class="launcher-loading">Reading app audio sessions…</p>`;
  if (!sessionState.supported) {
    return `${refresh}<div class="device-note">${icon('alert', 15)} <span>${esc(sessionState.error || 'App audio sessions could not be read.')}</span></div>`;
  }
  if (!sessionState.items.length) {
    return `${refresh}<div class="device-note"><span>No active app audio sessions right now. Start audio in an app, then choose <b>Refresh app levels</b>.</span></div>`;
  }
  const rows = sessionState.items
    .map((session) => {
      const volume = Math.round(Math.max(0, Math.min(1, Number(session.volume) || 0)) * 100);
      const label = session.name || 'App audio';
      return `<div class="app-volume-row" data-app-session="${esc(session.id)}">
        <div class="app-volume-name"><strong>${esc(label)}</strong><small>${session.processId ? `PID ${esc(String(session.processId))}` : 'Windows audio session'}</small></div>
        <div class="audio-volume-row app-volume-controls">
          <button type="button" class="audio-mute-btn${session.muted ? ' is-muted' : ''}" data-audio-session-mute="${esc(session.id)}" aria-label="${session.muted ? `Unmute ${esc(label)}` : `Mute ${esc(label)}`}" aria-pressed="${session.muted ? 'true' : 'false'}">${icon(session.muted ? 'mute' : 'volume', 17)}</button>
          <input type="range" class="audio-volume" min="0" max="100" step="1" value="${volume}" data-audio-session-volume="${esc(session.id)}" aria-label="Volume for ${esc(label)}" />
          <output class="audio-volume-value" data-audio-session-value="${esc(session.id)}">${volume}%</output>
        </div>
      </div>`;
    })
    .join('');
  return `${refresh}<div class="app-volume-list">${rows}</div>`;
}

function profileShortcutMarkup() {
  const profiles = state.hub.deviceProfiles || [];
  if (!isDesktop()) {
    return `<div class="device-profile-shortcut" id="device-profile-shortcut">
      <div class="device-profile-shortcut-head"><h3>${icon('keyboard', 14)} Profile shortcut</h3></div>
      <p class="field-help">Audio profile shortcuts work in the beast desktop app. This browser page cannot register a shortcut.</p>
    </div>`;
  }
  const selectedId = profiles.some((profile) => profile.id === profileShortcutState.profileId) ? profileShortcutState.profileId : '';
  const options = [
    '<option value="">Choose a profile</option>',
    ...profiles.map(
      (profile) => `<option value="${esc(profile.id)}"${profile.id === selectedId ? ' selected' : ''}>${esc(profile.name)}</option>`
    ),
  ].join('');
  const statusText = profileShortcutState.error
    ? profileShortcutState.error
    : profileShortcutState.shortcut && profileShortcutState.available
      ? `Active shortcut: ${profileShortcutState.shortcut} applies “${profileShortcutState.profileName}”.`
      : profileShortcutState.shortcut
        ? `Saved shortcut ${profileShortcutState.shortcut} points to a missing profile. Choose a profile and save again, or clear it.`
        : 'No profile shortcut saved.';
  const noProfiles = !profiles.length;
  return `<div class="device-profile-shortcut" id="device-profile-shortcut">
    <div class="device-profile-shortcut-head"><h3>${icon('keyboard', 14)} Profile shortcut</h3></div>
    <p class="field-help">Apply a saved profile's volume and mute levels with one shortcut, even when beast is hidden in the tray. Use a shortcut that is not used by the command palette or quick capture.</p>
    <div class="device-profile-shortcut-row">
      <label class="field"><span class="field-label">Saved profile</span><select id="device-profile-shortcut-profile" ${noProfiles ? 'disabled' : ''}>${options}</select></label>
      <label class="field"><span class="field-label">Shortcut</span><input id="device-profile-shortcut-input" type="text" maxlength="64" value="${esc(profileShortcutState.shortcut)}" placeholder="Ctrl+Alt+H" autocomplete="off" spellcheck="false" ${noProfiles ? 'disabled' : ''} /></label>
      <div class="device-profile-shortcut-actions">
        <button type="button" class="btn btn-accent btn-small" data-device-save-profile-shortcut ${noProfiles ? 'disabled' : ''}>Save shortcut</button>
        <button type="button" class="btn btn-quiet btn-small" data-device-clear-profile-shortcut ${profileShortcutState.shortcut ? '' : 'disabled'}>Clear</button>
      </div>
    </div>
    <p class="field-help" id="device-profile-shortcut-status" role="status">${esc(statusText)}</p>
    ${noProfiles ? '<p class="field-help">Save an audio profile above first.</p>' : ''}
  </div>`;
}

function peripheralMarkup(device) {
  const info = classifyPeripheral(device);
  const capability = info.capability;
  const connection = device.connection || 'Unknown';
  const battery = Number.isFinite(Number(device.batteryPercent)) && device.batteryPercent !== null && device.batteryPercent !== undefined
    ? `Battery ${Math.round(Number(device.batteryPercent))}%`
    : 'Not exposed by Windows for this device';
  const vendorId = device.vendorId ? String(device.vendorId).toLowerCase() : '';
  const productId = device.productId ? String(device.productId).toLowerCase() : '';
  return `<article class="device-card peripheral-card" data-device-card="${esc(device.id)}">
    <div class="device-card-head">
      <div class="device-title-wrap">
        <span class="device-icon">${icon(device.deviceClass === 'Keyboard' ? 'keyboard' : device.deviceClass === 'Mouse' || device.deviceClass === 'HIDClass' ? 'devices' : 'monitor', 18)}</span>
        <div class="device-title-copy">
          <h3>${esc(device.name)}</h3>
          <p class="device-sub">${esc(info.brand)}${info.model && info.model !== device.name ? ` · ${esc(info.model)}` : ''}</p>
        </div>
      </div>
      <div class="device-badges">
        <span class="device-badge">${esc(connection === 'USB wireless receiver' ? 'USB wireless receiver' : connection)}</span>
        <span class="capability-badge capability--${capabilityClass(capability)}">${esc(capability)}</span>
      </div>
    </div>
    <p class="device-summary">${esc(info.summary)}</p>
    <div class="device-card-actions">${renderActions(info.actions)}</div>
    <details class="device-details">
      <summary>Device support details</summary>
      <div class="device-details-body">
        <dl class="device-facts">
          <div><dt>Brand</dt><dd>${esc(info.brand)}</dd></div>
          <div><dt>Model</dt><dd>${esc(info.model || device.name || 'Not reported')}</dd></div>
          <div><dt>Class</dt><dd>${esc(device.deviceClass || 'Device')}</dd></div>
          <div><dt>Connection</dt><dd>${esc(connectionLabel(device))}</dd></div>
          <div><dt>Vendor ID</dt><dd class="device-id">${vendorId ? esc(vendorId) : 'Not reported by Windows'}</dd></div>
          <div><dt>Product ID</dt><dd class="device-id">${productId ? esc(productId) : 'Not reported by Windows'}</dd></div>
          <div><dt>Battery</dt><dd>${esc(battery)}</dd></div>
        </dl>
        <p class="device-note-text">${esc(info.note)}</p>
        <p class="device-note-text device-readonly-note">Scanning is read-only. beast does not inspect private manufacturer-app databases or configuration files, flash firmware, install input hooks, or simulate vendor-app clicks.</p>
      </div>
    </details>
  </article>`;
}

function peripheralsMarkup() {
  const periph = state.peripherals;
  if (!periph.loaded) return `<p class="launcher-loading">Scanning connected devices (read-only)…</p>`;
  if (!periph.supported) {
    return `<div class="device-note">${icon('alert', 15)} <span>${esc(periph.message || 'Device scanning is available on Windows.')}</span></div>`;
  }
  if (periph.error) {
    return `<div class="device-note">${icon('alert', 15)} <span>${esc(periph.error)}</span></div>`;
  }
  if (!periph.devices.length) {
    return `<div class="device-note">${icon('alert', 15)} <span>Windows did not report any connected peripherals in the scanned classes. Keyboards, mice, and USB or Bluetooth devices still work; beast only lists what Windows exposes.</span></div>`;
  }
  return `<div class="device-grid">${periph.devices.map(peripheralMarkup).join('')}</div>`;
}

function profilesMarkup() {
  const profiles = state.hub.deviceProfiles || [];
  return `<section class="project-panel device-profiles-panel" id="device-profiles">
    <div class="project-panel-head"><h2>${icon('layers', 16)} Audio profiles</h2><span class="fine">${profiles.length} saved</span></div>
    <p class="field-help">Save the current volume and mute states of connected audio endpoints, then restore them later. Saving reads current levels; restoring writes them only after you confirm.</p>
    <div class="device-profile-save">
      <label class="field"><span class="field-label">Profile name</span><input id="device-profile-name" type="text" maxlength="80" placeholder="e.g. Headset evening" autocomplete="off" /></label>
      <button type="button" class="btn btn-accent btn-small" data-device-save-profile ${isDesktop() && state.audio.devices.length ? '' : 'disabled'}>${icon('download', 14)} Save current audio levels</button>
    </div>
    ${!isDesktop() ? '<p class="field-help">Saving and restoring audio profiles works in the desktop app.</p>' : ''}
    ${profiles.length
      ? `<ul class="device-profile-list">${profiles
          .map(
            (profile) => `<li class="device-profile-row"><div><strong>${esc(profile.name)}</strong><small>${(profile.audio || []).length} ${(profile.audio || []).length === 1 ? 'endpoint' : 'endpoints'} · saved ${esc(formatRelative(profile.updatedAt || profile.createdAt) || 'recently')}</small></div><div class="device-profile-actions"><button type="button" class="btn btn-outline btn-small" data-device-restore-profile="${esc(profile.id)}" ${isDesktop() ? '' : 'disabled'}>Restore</button><button type="button" class="icon-btn" data-device-delete-profile="${esc(profile.id)}" aria-label="Delete profile ${esc(profile.name)}">${icon('trash', 14)}</button></div></li>`
          )
          .join('')}</ul>`
      : '<p class="field-help">No saved audio profiles yet.</p>'}
    ${profileShortcutMarkup()}
  </section>`;
}

export function devicesMarkup() {
  if (!state.hub.loaded || !state.audio.loaded || !state.peripherals.loaded || !appStatus.loaded || !sessionState.loaded || !profileShortcutState.loaded) triggerLoad();
  const audioCount = (state.audio.devices || []).length;
  const periphCount = (state.peripherals.devices || []).length;
  return `<section class="scene devices-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Devices &amp; Peripherals</span><span class="scene-count">${state.hub.loaded ? `${audioCount} audio · ${periphCount} peripherals` : 'Windows device hub'}</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
      <div class="launcher-head-actions">
        <button type="button" class="btn btn-outline btn-small" data-device-refresh>${icon('refresh', 15)} Scan again</button>
      </div>
    </header>
    <p class="launcher-lede">Scanning only reads device names, connection types, and status; it never changes settings. beast writes volume or mute only when you move a slider, press mute, or confirm restoring a profile in the desktop app. It does not flash firmware, install input hooks, or send unreviewed hardware commands.</p>
    <div class="device-banner">${icon('shield', 16)} <span><strong>Capability labels:</strong> <b>Direct control</b> means beast can change it now through Windows. <b>Status only</b> means Windows exposes information but no control here. <b>Requires manufacturer software</b> means the maker's app, configurator, or a separate community tool is needed. <b>Unsupported</b> means beast cannot safely control this device or connection. Open <b>Device support details</b> on a card for exact limits.</span></div>

    <section class="device-section" aria-labelledby="device-audio-title">
      <div class="project-panel-head"><h2 id="device-audio-title">${icon('volume', 16)} Audio devices</h2><span class="fine">Windows Core Audio · ${audioCount} active</span></div>
      ${audioMarkup()}
      <h3 class="device-group-title">${icon('volume', 15)} App volume</h3>
      ${appVolumeMarkup()}
    </section>

    <section class="device-section" aria-labelledby="device-peripheral-title">
      <div class="project-panel-head"><h2 id="device-peripheral-title">${icon('devices', 16)} Connected peripherals</h2><span class="fine">Read-only PnP scan</span></div>
      ${peripheralsMarkup()}
    </section>

    ${state.hub.loaded ? profilesMarkup() : '<p class="launcher-loading">Loading audio profiles…</p>'}
  </section>`;
}

/* ------------------------------------------------------------------ */
/* Actions                                                             */
/* ------------------------------------------------------------------ */

async function setVolume(endpointId, percent) {
  const volume = Math.max(0, Math.min(1, Number(percent) / 100));
  const device = state.audio.devices.find((item) => item.id === endpointId);
  try {
    await invokeTauri('audio_set_volume', { id: endpointId, volume });
    if (device) device.volume = volume;
    const label = document.querySelector(`[data-audio-volume-value="${CSS.escape(endpointId)}"]`);
    if (label) label.textContent = `${Math.round(volume * 100)}%`;
    showToast(`${device?.name || 'Audio device'} volume set to ${Math.round(volume * 100)}%.`, { duration: 2400 });
  } catch (error) {
    const message = typeof error === 'string' ? error : error?.message || 'Windows did not change the volume.';
    showToast(message, { duration: 6000 });
    await loadAudioDevices();
    rerender();
  }
}

async function setSessionVolume(endpointId, percent) {
  const volume = Math.max(0, Math.min(1, Number(percent) / 100));
  const session = sessionState.items.find((item) => item.id === endpointId);
  try {
    await invokeTauri('audio_set_session_volume', { id: endpointId, volume });
    if (session) session.volume = volume;
    const label = document.querySelector(`[data-audio-session-value="${CSS.escape(endpointId)}"]`);
    if (label) label.textContent = `${Math.round(volume * 100)}%`;
    showToast(`${session?.name || 'App'} volume set to ${Math.round(volume * 100)}%.`, { duration: 2400 });
  } catch (error) {
    const message = typeof error === 'string' ? error : error?.message || 'Windows did not change the app volume.';
    showToast(message, { duration: 6000 });
    await loadAudioSessions();
    rerender();
  }
}

async function restoreProfile(profile) {
  const snapshots = profile.audio || [];
  const connected = new Map((state.audio.devices || []).map((device) => [device.id, device]));
  let applied = 0;
  let skipped = 0;
  const failures = [];
  for (const snapshot of snapshots) {
    const device = connected.get(snapshot.endpointId);
    if (!device) {
      skipped += 1;
      continue;
    }
    try {
      if (typeof snapshot.volume === 'number' && Number.isFinite(snapshot.volume)) {
        await invokeTauri('audio_set_volume', { id: snapshot.endpointId, volume: snapshot.volume });
      }
      await invokeTauri('audio_set_mute', { id: snapshot.endpointId, muted: Boolean(snapshot.muted) });
      applied += 1;
    } catch (error) {
      failures.push(typeof error === 'string' ? error : error?.message || 'Could not restore an endpoint.');
    }
  }
  await loadAudioDevices();
  rerender();
  if (failures.length) showToast(`${applied} endpoints restored. ${failures[0]}`, { duration: 7000 });
  else showToast(`Restored ${applied} ${applied === 1 ? 'audio endpoint' : 'audio endpoints'} from “${profile.name}”${skipped ? ` (${skipped} not connected or skipped)` : ''}.`, { duration: 5500 });
}

export function handleDevicesClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  if (target.closest('[data-device-refresh]')) {
    triggerLoad();
    loadAudioDevices().then(() => rerender());
    loadAudioSessions().then(() => rerender());
    loadProfileShortcutStatus().then(() => rerender());
    loadPeripherals({ refresh: true }).then(() => rerender());
    loadManufacturerApps().then(() => rerender());
    return true;
  }
  if (target.closest('[data-audio-sessions-refresh]')) {
    if (!isDesktop()) return true;
    sessionState.loading = true;
    target.closest('[data-audio-sessions-refresh]').disabled = true;
    loadAudioSessions().then(() => rerender());
    return true;
  }
  const sessionMute = target.closest('[data-audio-session-mute]');
  if (sessionMute) {
    const id = sessionMute.dataset.audioSessionMute;
    const session = sessionState.items.find((item) => item.id === id);
    if (!session || !isDesktop()) return true;
    sessionMute.disabled = true;
    const label = session.name || 'App';
    invokeTauri('audio_set_session_mute', { id, muted: !session.muted })
      .then(async () => {
        await loadAudioSessions();
        rerender();
        showToast(`${label} ${session.muted ? 'unmuted' : 'muted'}.`, { duration: 2600 });
      })
      .catch((error) => {
        sessionMute.disabled = false;
        showToast(typeof error === 'string' ? error : error?.message || 'Windows did not change app mute.', { duration: 6000 });
      });
    return true;
  }
  const saveProfileShortcut = target.closest('[data-device-save-profile-shortcut]');
  if (saveProfileShortcut) {
    if (!isDesktop()) return true;
    const select = document.querySelector('#device-profile-shortcut-profile');
    const input = document.querySelector('#device-profile-shortcut-input');
    const shortcut = input?.value.trim() || '';
    const profileId = select?.value || '';
    if (!shortcut) {
      showToast('Enter a shortcut such as Ctrl+Alt+H.', { duration: 4500 });
      input?.focus();
      return true;
    }
    if (!profileId) {
      showToast('Choose a saved audio profile first.', { duration: 4500 });
      select?.focus();
      return true;
    }
    saveProfileShortcut.disabled = true;
    invokeTauri('set_audio_profile_shortcut', { shortcut, profileId })
      .then(async () => {
        await loadProfileShortcutStatus();
        rerender();
        showToast(`Profile shortcut saved: ${shortcut}.`, { duration: 4500 });
      })
      .catch((error) => {
        if (saveProfileShortcut.isConnected) saveProfileShortcut.disabled = false;
        showToast(typeof error === 'string' ? error : error?.message || 'Could not save that profile shortcut.', { duration: 6500 });
      });
    return true;
  }
  const clearProfileShortcut = target.closest('[data-device-clear-profile-shortcut]');
  if (clearProfileShortcut) {
    if (!isDesktop()) return true;
    clearProfileShortcut.disabled = true;
    invokeTauri('set_audio_profile_shortcut', { shortcut: '', profileId: '' })
      .then(async () => {
        await loadProfileShortcutStatus();
        rerender();
        showToast('Profile shortcut cleared.', { duration: 3500 });
      })
      .catch((error) => {
        if (clearProfileShortcut.isConnected) clearProfileShortcut.disabled = false;
        showToast(typeof error === 'string' ? error : error?.message || 'Could not clear the profile shortcut.', { duration: 6000 });
      });
    return true;
  }
  if (target.closest('[data-device-sound-settings]')) {
    if (!isDesktop()) {
      showToast('Windows Sound settings shortcuts work in the beast desktop app.', { duration: 5500 });
      return true;
    }
    invokeTauri('open_settings_page', { page: 'sound' }).catch((error) => showToast(typeof error === 'string' ? error : error?.message || 'Could not open Windows Sound settings.', { duration: 5500 }));
    return true;
  }
  if (target.closest('[data-device-settings]')) {
    if (!isDesktop()) {
      showToast('Windows device settings shortcuts work in the beast desktop app.', { duration: 5500 });
      return true;
    }
    invokeTauri('open_settings_page', { page: 'devices' }).catch((error) => showToast(typeof error === 'string' ? error : error?.message || 'Could not open Windows device settings.', { duration: 5500 }));
    return true;
  }
  const openApp = target.closest('[data-device-open-app]');
  if (openApp) {
    const app = openApp.dataset.deviceOpenApp;
    const fallbackUrl = openApp.dataset.deviceFallbackUrl;
    if (!APP_LINKS[app]) return true;
    if (!isDesktop()) {
      if (/^https:\/\//i.test(fallbackUrl || '')) window.open(fallbackUrl, '_blank', 'noopener');
      return true;
    }
    if (openApp.disabled) return true;
    openApp.disabled = true;
    invokeTauri('open_manufacturer_app', { app })
      .then((result) => {
        if (result === 'website') {
          showToast(`${APP_LINKS[app].name} was not found in its known install locations. Opened the official page instead.`, { duration: 6000 });
        }
      })
      .catch((error) => showToast(typeof error === 'string' ? error : error?.message || `Could not open ${APP_LINKS[app].name}.`, { duration: 6000 }))
      .finally(() => {
        if (openApp.isConnected) openApp.disabled = false;
      });
    return true;
  }
  const openUrl = target.closest('[data-device-open-url]');
  if (openUrl) {
    const url = openUrl.dataset.deviceOpenUrl;
    if (!/^https:\/\//i.test(url)) return true;
    if (isDesktop()) {
      invokeTauri('launch_target', { target: url, args: null, workingDir: null }).catch((error) => showToast(typeof error === 'string' ? error : error?.message || 'Could not open that page.', { duration: 5500 }));
    } else {
      window.open(url, '_blank', 'noopener');
    }
    return true;
  }
  const mute = target.closest('[data-audio-mute]');
  if (mute) {
    const id = mute.dataset.audioMute;
    const device = state.audio.devices.find((item) => item.id === id);
    if (!device || !isDesktop()) return true;
    mute.disabled = true;
    invokeTauri('audio_set_mute', { id, muted: !device.muted })
      .then(async () => {
        await loadAudioDevices();
        rerender();
        showToast(`${device.name} ${device.muted ? 'unmuted' : 'muted'}.`, { duration: 2600 });
      })
      .catch((error) => {
        mute.disabled = false;
        showToast(typeof error === 'string' ? error : error?.message || 'Windows did not change mute.', { duration: 6000 });
      });
    return true;
  }
  if (target.closest('[data-device-save-profile]')) {
    if (!isDesktop()) return true;
    const input = document.querySelector('#device-profile-name');
    const name = input?.value.trim() || '';
    if (!name) {
      showToast('Give this audio profile a name.', { duration: 4500 });
      input?.focus();
      return true;
    }
    const audio = (state.audio.devices || []).map((device) => ({
      endpointId: device.id,
      name: device.name,
      direction: device.direction,
      volume: device.volume,
      muted: Boolean(device.muted),
    }));
    if (!audio.length) {
      showToast('No active audio endpoints to save.', { duration: 4500 });
      return true;
    }
    createDeviceProfile({ name, audio })
      .then(() => {
        rerender();
        showToast(`Audio profile “${name}” saved.`);
      })
      .catch((error) => showToast(error?.message || 'Could not save that audio profile.', { duration: 5500 }));
    return true;
  }
  const restore = target.closest('[data-device-restore-profile]');
  if (restore) {
    if (!isDesktop()) return true;
    const profile = (state.hub.deviceProfiles || []).find((item) => item.id === restore.dataset.deviceRestoreProfile);
    if (!profile) return true;
    openConfirm({
      eyebrow: 'Audio profiles',
      title: `Restore “${profile.name}”?`,
      bodyHtml: '<p>This changes volume and mute for connected audio endpoints saved in this profile. Headset or speaker volume may change right away.</p>',
      confirmLabel: 'Restore volume & mute',
      danger: false,
      onConfirm: async () => {
        await restoreProfile(profile);
      },
    });
    return true;
  }
  const removeProfile = target.closest('[data-device-delete-profile]');
  if (removeProfile) {
    const profile = (state.hub.deviceProfiles || []).find((item) => item.id === removeProfile.dataset.deviceDeleteProfile);
    if (!profile) return true;
    openConfirm({
      eyebrow: 'Audio profiles',
      title: `Delete “${profile.name}”?`,
      bodyHtml: '<p>This deletes the saved audio levels only. Current volume and mute are not changed.</p>',
      confirmLabel: 'Delete profile',
      onConfirm: async () => {
        await deleteDeviceProfile(profile.id);
        if (isDesktop() && profileShortcutState.profileId === profile.id) {
          try {
            await invokeTauri('set_audio_profile_shortcut', { shortcut: '', profileId: '' });
          } catch {
            // The shortcut can still be cleared from the profile shortcut controls.
          }
          await loadProfileShortcutStatus();
        }
        rerender();
        showToast(`Audio profile “${profile.name}” deleted.`);
      },
    });
    return true;
  }
  return false;
}

export function mountDevicesView() {
  mountController?.abort();
  mountController = new AbortController();
  const { signal } = mountController;
  if (state.route !== 'devices') return;
  document.querySelectorAll('[data-audio-volume]').forEach((input) => {
    input.addEventListener('input', () => {
      const id = input.dataset.audioVolume;
      const label = document.querySelector(`[data-audio-volume-value="${CSS.escape(id)}"]`);
      if (label) label.textContent = `${input.value}%`;
    }, { signal });
    input.addEventListener('change', () => {
      if (!isDesktop()) return;
      const id = input.dataset.audioVolume;
      input.disabled = true;
      setVolume(id, input.value).finally(() => {
        if (input.isConnected) input.disabled = false;
      });
    }, { signal });
  });
  document.querySelectorAll('[data-audio-session-volume]').forEach((input) => {
    input.addEventListener('input', () => {
      const id = input.dataset.audioSessionVolume;
      const label = document.querySelector(`[data-audio-session-value="${CSS.escape(id)}"]`);
      if (label) label.textContent = `${input.value}%`;
    }, { signal });
    input.addEventListener('change', () => {
      if (!isDesktop()) return;
      const id = input.dataset.audioSessionVolume;
      input.disabled = true;
      setSessionVolume(id, input.value).finally(() => {
        if (input.isConnected) input.disabled = false;
      });
    }, { signal });
  });
}

window.addEventListener('beast:audio-profile-applied', (event) => {
  const detail = event.detail || {};
  if (isDesktop()) {
    loadAudioDevices()
      .then(() => {
        if (state.route === 'devices') rerender();
      })
      .catch(() => {});
  }
  const name = detail.profileName || 'Audio profile';
  if (detail.ok === false && detail.error) {
    if (document.visibilityState === 'visible') showToast(`Profile shortcut failed: ${detail.error}`, { duration: 6500 });
    return;
  }
  if (document.visibilityState === 'visible') {
    const applied = Number(detail.applied) || 0;
    const skipped = Number(detail.skipped) || 0;
    showToast(`Applied “${name}” to ${applied} ${applied === 1 ? 'endpoint' : 'endpoints'}${skipped ? ` (${skipped} skipped)` : ''}.`, { duration: 5000 });
  }
});

export function deviceStatusSummary() {
  const audio = state.audio.devices || [];
  const defaultPlayback = audio.find((device) => device.direction !== 'capture' && device.isDefault) || audio.find((device) => device.direction !== 'capture');
  const peripherals = state.peripherals.devices || [];
  const manufacturerCount = peripherals.filter((device) => classifyPeripheral(device).capability === CAP.software).length;
  if (!state.audio.loaded && !state.peripherals.loaded) return { loading: true, text: 'Checking audio and connected devices…' };
  return {
    loading: false,
    defaultPlayback: defaultPlayback ? defaultPlayback.name : '',
    audioCount: audio.length,
    peripheralCount: peripherals.length,
    manufacturerCount,
  };
}
