/* Reminders and countdown timers: local storage, upcoming/finished lists, and links into beast. */

import { state, api, showToast } from './core.js';
import { esc, icon, pad2, dateTimeLocalValue, isoFromLocal } from './utils.js';
import { loadLauncher } from './launcher.js';
import { ensureHub } from './hub.js';

let tickTimer = null;
let refreshTimer = null;
let initialized = false;
let busyIds = new Set();

function defaultReminderValue() {
  const date = new Date(Date.now() + 60 * 60 * 1000);
  date.setSeconds(0, 0);
  const minutes = Math.ceil(date.getMinutes() / 5) * 5;
  date.setMinutes(minutes);
  return dateTimeLocalValue(date);
}

function formatDue(value) {
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return 'Unknown time';
  const now = new Date();
  const sameDay = date.toDateString() === now.toDateString();
  const tomorrow = new Date(now);
  tomorrow.setDate(now.getDate() + 1);
  const time = new Intl.DateTimeFormat('en-GB', { hour: '2-digit', minute: '2-digit' }).format(date);
  if (sameDay) return `Today, ${time}`;
  if (date.toDateString() === tomorrow.toDateString()) return `Tomorrow, ${time}`;
  return new Intl.DateTimeFormat('en-GB', {
    weekday: 'short',
    day: 'numeric',
    month: 'short',
    hour: '2-digit',
    minute: '2-digit',
  }).format(date);
}

function formatFinished(reminder) {
  const value = reminder.status === 'completed' ? reminder.completedAt : reminder.dismissedAt;
  const stamp = value && !Number.isNaN(new Date(value).getTime()) ? formatDue(value) : 'Earlier';
  return `${reminder.status === 'completed' ? 'Completed' : 'Dismissed'} ${stamp}`;
}

function countdownText(dueAt, now = Date.now()) {
  const diff = new Date(dueAt).getTime() - now;
  if (!Number.isFinite(diff)) return '';
  if (diff <= 0) return 'Due now';
  const total = Math.ceil(diff / 1000);
  if (total < 3600) return `${pad2(Math.floor(total / 60))}:${pad2(total % 60)}`;
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const seconds = total % 60;
  return `${hours}h ${pad2(minutes)}m ${pad2(seconds)}s`;
}

function linkParts(value) {
  if (typeof value !== 'string' || !value) return null;
  const index = value.indexOf(':');
  if (index < 1) return null;
  return { type: value.slice(0, index), id: value.slice(index + 1) };
}

function linkValue(link) {
  return link ? `${link.type}:${link.id}` : '';
}

function linkInfo(link) {
  if (!link) return null;
  if (link.type === 'item') {
    const item = state.library.items.find((entry) => entry.id === link.id);
    return { label: item ? item.title || 'Untitled item' : 'Saved item no longer exists', exists: Boolean(item), href: linkValue(link) };
  }
  if (link.type === 'shelf') {
    const slot = Number(link.id);
    if (!Number.isInteger(slot) || slot < 0 || slot > 4) {
      return { label: 'Shelf no longer exists', exists: false, href: linkValue(link) };
    }
    const entry = state.library.shelf?.[slot];
    const collection = state.library.collections.find((item) => item.id === entry?.collectionId);
    const name = entry?.title || collection?.name || `Shelf ${pad2(slot + 1)}`;
    return { label: `Shelf ${pad2(slot + 1)} · ${name}`, exists: true, href: linkValue(link) };
  }
  if (link.type === 'launcher') {
    const entry = state.launcher.entries.find((item) => item.id === link.id);
    return { label: entry ? entry.name : 'Game or app no longer exists', exists: Boolean(entry), href: linkValue(link) };
  }
  if (link.type === 'project') {
    const project = (state.hub.projects || []).find((item) => item.id === link.id);
    return { label: project ? project.name : 'Project no longer exists', exists: Boolean(project), href: linkValue(link) };
  }
  return null;
}

function linkOptionsMarkup(selected = '') {
  const options = [];
  const items = state.library.items || [];
  if (items.length) {
    options.push(`<optgroup label="Saved captures and thoughts">${items
      .map((item) => `<option value="item:${esc(item.id)}"${selected === `item:${item.id}` ? ' selected' : ''}>${esc(item.title || 'Untitled item')}</option>`)
      .join('')}</optgroup>`);
  }
  const shelves = Array.from({ length: 5 }, (_, slot) => {
    const entry = state.library.shelf?.[slot];
    const collection = state.library.collections.find((item) => item.id === entry?.collectionId);
    const name = entry?.title || collection?.name || 'Not assigned';
    return `<option value="shelf:${slot}"${selected === `shelf:${slot}` ? ' selected' : ''}>Shelf ${pad2(slot + 1)} · ${esc(name)}</option>`;
  }).join('');
  options.push(`<optgroup label="Opening shelves">${shelves}</optgroup>`);
  const projects = state.hub.projects || [];
  if (projects.length) {
    options.push(`<optgroup label="Projects">${projects
      .map((project) => `<option value="project:${esc(project.id)}"${selected === `project:${project.id}` ? ' selected' : ''}>${esc(project.name)}</option>`)
      .join('')}</optgroup>`);
  }
  const entries = state.launcher.entries || [];
  if (entries.length) {
    options.push(`<optgroup label="Games & Apps">${entries
      .map((entry) => `<option value="launcher:${esc(entry.id)}"${selected === `launcher:${entry.id}` ? ' selected' : ''}>${esc(entry.name)}</option>`)
      .join('')}</optgroup>`);
  }
  return `<option value="">No linked item</option>${options.join('')}`;
}

function fillReminderLinkOptions() {
  for (const id of ['#reminder-link', '#timer-link']) {
    const select = document.querySelector(id);
    if (!select) continue;
    let current = select.value;
    if (!current && id === '#reminder-link' && state.pendingReminderLink) current = state.pendingReminderLink;
    select.innerHTML = linkOptionsMarkup(current);
    if (current && !Array.from(select.options).some((option) => option.value === current)) select.value = '';
    else if (current) select.value = current;
  }
  if (state.pendingReminderLink && document.querySelector('#reminder-link')) {
    state.pendingReminderLink = '';
  }
}

function reminderItemMarkup(reminder) {
  const isUpcoming = reminder.status === 'upcoming';
  const focused = state.reminders.focusId === reminder.id;
  const linked = linkInfo(reminder.link);
  const kindLabel = reminder.kind === 'timer' ? 'Timer' : 'Reminder';
  const actionButtons = isUpcoming
    ? `<button type="button" class="btn btn-quiet btn-small" data-reminder-action="snooze" data-reminder-id="${esc(reminder.id)}"${busyIds.has(reminder.id) ? ' disabled' : ''}>${icon('clock', 13)} Snooze 10 min</button>
       <button type="button" class="btn btn-accent btn-small" data-reminder-action="done" data-reminder-id="${esc(reminder.id)}"${busyIds.has(reminder.id) ? ' disabled' : ''}>${icon('check', 13)} Done</button>
       <button type="button" class="btn btn-quiet btn-small" data-reminder-action="dismiss" data-reminder-id="${esc(reminder.id)}"${busyIds.has(reminder.id) ? ' disabled' : ''}>Dismiss</button>`
    : `<button type="button" class="btn btn-outline btn-small" data-reminder-action="reopen" data-reminder-id="${esc(reminder.id)}"${busyIds.has(reminder.id) ? ' disabled' : ''}>${icon('refresh', 13)} Reopen</button>`;
  return `<article class="reminder-item${focused ? ' is-focused' : ''}${reminder.status !== 'upcoming' ? ' is-finished' : ''}" data-reminder-id="${esc(reminder.id)}">
    <div class="reminder-item-main">
      <span class="reminder-item-icon" aria-hidden="true">${icon(reminder.kind === 'timer' ? 'timer' : 'bell', 17)}</span>
      <div class="reminder-item-copy">
        <div class="reminder-item-title-row">
          <h3>${esc(reminder.title)}</h3>
          <span class="reminder-kind">${kindLabel}</span>
        </div>
        <p class="reminder-meta">
          ${
            isUpcoming
              ? `<span>${esc(formatDue(reminder.dueAt))}</span><span class="reminder-countdown" data-reminder-countdown data-due="${esc(reminder.dueAt)}">${esc(countdownText(reminder.dueAt))}</span>`
              : `<span>${esc(formatFinished(reminder))}</span><span>Was due ${esc(formatDue(reminder.dueAt))}</span>`
          }
        </p>
        ${
          linked
            ? `<button type="button" class="reminder-link-chip${linked.exists ? '' : ' is-missing'}" data-reminder-link="${esc(linked.href)}">${icon('link', 12)} ${esc(linked.label)}</button>`
            : ''
        }
      </div>
    </div>
    <div class="reminder-item-actions">${actionButtons}</div>
  </article>`;
}

function reminderListSection(title, items, emptyText, sectionKey) {
  return `<section class="reminder-list-section" data-reminder-section="${sectionKey}">
    <div class="reminder-section-head">
      <h2>${esc(title)} <span>${items.length}</span></h2>
    </div>
    ${
      items.length
        ? `<div class="reminder-list">${items.map(reminderItemMarkup).join('')}</div>`
        : `<p class="reminder-empty">${esc(emptyText)}</p>`
    }
  </section>`;
}

function reminderListsMarkup() {
  const all = state.reminders.reminders || [];
  const upcoming = all.filter((reminder) => reminder.status === 'upcoming').sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  const completed = all.filter((reminder) => reminder.status === 'completed').sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const dismissed = all.filter((reminder) => reminder.status === 'dismissed').sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  if (!state.reminders.loaded && !all.length) {
    return `<p class="reminder-empty">Loading reminders…</p>`;
  }
  return `${state.reminders.error ? `<p class="form-error" role="alert">${esc(state.reminders.error)} <button type="button" class="link-btn" data-reminder-refresh>Try again</button></p>` : ''}
    ${reminderListSection('Upcoming', upcoming, 'Nothing scheduled yet. Set a reminder or start a timer to see it here.', 'upcoming')}
    ${reminderListSection('Completed', completed, 'Finished reminders will collect here.', 'completed')}
    ${reminderListSection('Dismissed', dismissed, 'Dismissed reminders will stay here until you reopen them.', 'dismissed')}`;
}

export function remindersMarkup() {
  const kind = state.reminders.formKind === 'timer' ? 'timer' : 'reminder';
  const upcomingCount = (state.reminders.reminders || []).filter((item) => item.status === 'upcoming').length;
  return `<section class="scene reminders-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Reminders</span><span class="scene-count" id="reminders-scene-count">${upcomingCount ? `${upcomingCount} upcoming` : 'Nothing scheduled'}</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
    </header>
    <p class="reminders-lede">Set a reminder for a chosen date and time, or start a countdown timer. Link a reminder to a saved capture, thought, shelf, or game when you want a quick way back.</p>
    <div class="reminders-run-note" role="note">
      ${icon('bell', 17)}
      <span><strong>Reminders run while beast is open or hidden in the Windows tray.</strong> If you choose Quit, beast fully exits and reminders stop until you open it again.</span>
    </div>
    <div class="reminders-layout">
      <section class="reminder-compose" aria-labelledby="reminder-form-title">
        <header class="reminder-compose-head">
          <div>
            <p class="eyebrow">New <span class="eyebrow-slash">/</span> Local</p>
            <h2 id="reminder-form-title">${kind === 'timer' ? 'Start a countdown' : 'Set a reminder'}</h2>
          </div>
        </header>
        <div class="reminder-kind-tabs" role="tablist" aria-label="Reminder type">
          <button type="button" class="reminder-kind-tab${kind === 'reminder' ? ' is-active' : ''}" role="tab" aria-selected="${kind === 'reminder'}" data-reminder-kind="reminder">${icon('bell', 14)} Reminder</button>
          <button type="button" class="reminder-kind-tab${kind === 'timer' ? ' is-active' : ''}" role="tab" aria-selected="${kind === 'timer'}" data-reminder-kind="timer">${icon('timer', 14)} Countdown timer</button>
        </div>
        <form id="reminder-form" class="reminder-form" data-kind="${kind}" novalidate>
          <div class="reminder-fields" data-reminder-fields="reminder"${kind === 'timer' ? ' hidden' : ''}>
            <label class="field">
              <span class="field-label">What should beast remind you about?</span>
              <input id="reminder-title" type="text" maxlength="120" autocomplete="off" placeholder="Call the dentist" />
            </label>
            <label class="field">
              <span class="field-label">Date and time</span>
              <input id="reminder-when" type="datetime-local" value="${defaultReminderValue()}" min="${dateTimeLocalValue(new Date())}" />
            </label>
            <label class="field">
              <span class="field-label">Link to something in beast <span class="opt">Optional</span></span>
              <select id="reminder-link">${linkOptionsMarkup()}</select>
              <span class="field-help">Link a saved item, opening shelf, or game from Games &amp; Apps.</span>
            </label>
          </div>
          <div class="reminder-fields" data-reminder-fields="timer"${kind === 'reminder' ? ' hidden' : ''}>
            <label class="field">
              <span class="field-label">Timer name <span class="opt">Optional</span></span>
              <input id="timer-title" type="text" maxlength="120" autocomplete="off" placeholder="Tea break" />
            </label>
            <div class="reminder-duration-grid">
              <label class="field">
                <span class="field-label">Minutes</span>
                <input id="timer-minutes" type="number" min="0" max="1440" step="1" value="10" inputmode="numeric" />
              </label>
              <label class="field">
                <span class="field-label">Seconds</span>
                <input id="timer-seconds" type="number" min="0" max="59" step="1" value="0" inputmode="numeric" />
              </label>
            </div>
            <div class="reminder-presets" role="group" aria-label="Timer presets">
              <span class="field-help">Quick start:</span>
              <button type="button" class="reminder-preset" data-reminder-preset="5">5 min</button>
              <button type="button" class="reminder-preset" data-reminder-preset="10">10 min</button>
              <button type="button" class="reminder-preset" data-reminder-preset="25">25 min</button>
              <button type="button" class="reminder-preset" data-reminder-preset="60">1 hour</button>
            </div>
            <label class="field">
              <span class="field-label">Link to something in beast <span class="opt">Optional</span></span>
              <select id="timer-link">${linkOptionsMarkup()}</select>
            </label>
          </div>
          <p class="form-error" id="reminder-form-error" role="alert" hidden></p>
          <div class="reminder-form-actions">
            <span class="foot-note">Saved on this device. A Windows notification opens when it is due.</span>
            <button type="submit" class="btn btn-accent btn-small" id="reminder-submit">${icon('plus', 14)} ${kind === 'timer' ? 'Start timer' : 'Set reminder'}</button>
          </div>
        </form>
      </section>
      <div class="reminders-lists" id="reminders-lists">${reminderListsMarkup()}</div>
    </div>
  </section>`;
}

export function updateReminderBadge() {
  const upcoming = (state.reminders.reminders || []).filter((item) => item.status === 'upcoming').length;
  document.querySelectorAll('[data-reminder-badge]').forEach((badge) => {
    badge.textContent = String(upcoming);
    badge.hidden = upcoming === 0;
  });
}

function updateRemindersDom() {
  const lists = document.querySelector('#reminders-lists');
  if (lists) lists.innerHTML = reminderListsMarkup();
  const sceneCount = document.querySelector('#reminders-scene-count');
  const upcomingCount = (state.reminders.reminders || []).filter((item) => item.status === 'upcoming').length;
  if (sceneCount) sceneCount.textContent = upcomingCount ? `${upcomingCount} upcoming` : 'Nothing scheduled';
  updateReminderBadge();
  updateCountdowns();
}

function updateCountdowns() {
  const now = Date.now();
  document.querySelectorAll('[data-reminder-countdown]').forEach((element) => {
    const text = countdownText(element.dataset.due, now);
    element.textContent = text;
    element.classList.toggle('is-due', text === 'Due now');
  });
}

function syncTickTimer() {
  const shouldRun = state.route === 'reminders' && Boolean(document.querySelector('#reminders-lists')) && !document.hidden;
  if (shouldRun && !tickTimer) {
    tickTimer = setInterval(updateCountdowns, 1000);
  } else if (!shouldRun && tickTimer) {
    clearInterval(tickTimer);
    tickTimer = null;
  }
}

function stopTimers() {
  if (tickTimer) clearInterval(tickTimer);
  if (refreshTimer) clearInterval(refreshTimer);
  tickTimer = null;
  refreshTimer = null;
}

export async function refreshReminders({ silent = true } = {}) {
  try {
    const data = await api('/api/reminders');
    state.reminders.reminders = Array.isArray(data.reminders) ? data.reminders : [];
    state.reminders.loaded = true;
    state.reminders.error = '';
  } catch (error) {
    state.reminders.loaded = true;
    state.reminders.error = error?.message || 'Could not load reminders.';
    if (!silent) showToast(state.reminders.error, { duration: 6000 });
  }
  updateRemindersDom();
}

async function runAction(id, action, button) {
  if (!id || busyIds.has(id)) return;
  busyIds.add(id);
  if (button) button.disabled = true;
  try {
    const data = await api(`/api/reminders/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: { action, minutes: 10 },
    });
    if (data?.reminder) {
      const index = state.reminders.reminders.findIndex((item) => item.id === data.reminder.id);
      if (index >= 0) state.reminders.reminders[index] = data.reminder;
      else state.reminders.reminders.push(data.reminder);
      updateRemindersDom();
    }
    const messages = {
      done: 'Marked as done.',
      dismiss: 'Reminder dismissed.',
      snooze: 'Snoozed for 10 minutes.',
      reopen: 'Reminder reopened.',
    };
    showToast(messages[action] || 'Reminder updated.');
    refreshReminders();
  } catch (error) {
    showToast(error?.message || 'Could not update that reminder.', { duration: 6000 });
  } finally {
    busyIds.delete(id);
    if (button && button.isConnected) button.disabled = false;
  }
}

async function openReminderLink(value) {
  const parts = linkParts(value);
  if (!parts) return;
  const link = { type: parts.type, id: parts.id };
  const info = linkInfo(link);
  if (info && !info.exists) {
    showToast('That linked item, shelf, project, or game no longer exists.', { duration: 5500 });
    return;
  }
  if (parts.type === 'project') {
    state.hubFocusProjectId = parts.id;
    if (location.hash === '#/projects') window.dispatchEvent(new HashChangeEvent('hashchange'));
    else location.hash = '#/projects';
    return;
  }
  if (parts.type === 'item') {
    const { openInspector } = await import('./inspector.js');
    openInspector(parts.id, document.activeElement);
    return;
  }
  if (parts.type === 'shelf') {
    location.hash = `#/library?shelf=${Number(parts.id)}`;
    return;
  }
  if (parts.type === 'launcher') {
    location.hash = '#/games';
    setTimeout(() => {
      const card = document.querySelector(`[data-launcher-card="${CSS.escape(parts.id)}"]`);
      if (card) {
        card.scrollIntoView({ block: 'center', behavior: 'smooth' });
        card.classList.add('is-focused');
        setTimeout(() => card.classList.remove('is-focused'), 2200);
      }
    }, 300);
  }
}

export function handleRemindersClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  const kindButton = target.closest('[data-reminder-kind]');
  if (kindButton && kindButton.closest('.reminders-scene')) {
    const kind = kindButton.dataset.reminderKind === 'timer' ? 'timer' : 'reminder';
    state.reminders.formKind = kind;
    const form = document.querySelector('#reminder-form');
    document.querySelectorAll('[data-reminder-kind]').forEach((button) => {
      const active = button.dataset.reminderKind === kind;
      button.classList.toggle('is-active', active);
      button.setAttribute('aria-selected', String(active));
    });
    document.querySelectorAll('[data-reminder-fields]').forEach((fields) => {
      fields.hidden = fields.dataset.reminderFields !== kind;
    });
    if (form) form.dataset.kind = kind;
    const title = document.querySelector('#reminder-form-title');
    if (title) title.textContent = kind === 'timer' ? 'Start a countdown' : 'Set a reminder';
    const submit = document.querySelector('#reminder-submit');
    if (submit) submit.innerHTML = `${icon('plus', 14)} ${kind === 'timer' ? 'Start timer' : 'Set reminder'}`;
    const errorElement = document.querySelector('#reminder-form-error');
    if (errorElement) errorElement.hidden = true;
    (kind === 'timer' ? document.querySelector('#timer-title') : document.querySelector('#reminder-title'))?.focus();
    return true;
  }
  const preset = target.closest('[data-reminder-preset]');
  if (preset) {
    const minutes = document.querySelector('#timer-minutes');
    const seconds = document.querySelector('#timer-seconds');
    if (minutes) minutes.value = preset.dataset.reminderPreset;
    if (seconds) seconds.value = '0';
    preset.closest('.reminder-presets')?.querySelectorAll('[data-reminder-preset]').forEach((button) => {
      button.classList.toggle('is-active', button === preset);
    });
    minutes?.focus();
    return true;
  }
  const actionButton = target.closest('[data-reminder-action]');
  if (actionButton) {
    const id = actionButton.dataset.reminderId;
    const action = actionButton.dataset.reminderAction;
    if (action === 'snooze') {
      const item = state.reminders.reminders.find((entry) => entry.id === id);
      if (item && item.kind === 'timer') {
        runAction(id, 'snooze', actionButton);
        return true;
      }
    }
    runAction(id, action, actionButton);
    return true;
  }
  const linkButton = target.closest('[data-reminder-link]');
  if (linkButton) {
    openReminderLink(linkButton.dataset.reminderLink);
    return true;
  }
  if (target.closest('[data-reminder-refresh]')) {
    refreshReminders({ silent: false });
    return true;
  }
  return false;
}

export function mountRemindersView() {
  const form = document.querySelector('#reminder-form');
  if (form) {
    form.addEventListener('submit', async (event) => {
      event.preventDefault();
      const errorElement = document.querySelector('#reminder-form-error');
      const submit = document.querySelector('#reminder-submit');
      const showError = (message) => {
        if (!errorElement) return;
        errorElement.textContent = message;
        errorElement.hidden = !message;
      };
      showError('');
      const kind = form.dataset.kind === 'timer' ? 'timer' : 'reminder';
      let payload;
      if (kind === 'timer') {
        const title = document.querySelector('#timer-title')?.value.trim() || 'Timer';
        const minutes = Number(document.querySelector('#timer-minutes')?.value);
        const seconds = Number(document.querySelector('#timer-seconds')?.value);
        if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || minutes < 0 || seconds < 0 || minutes > 1440 || seconds > 59) {
          showError('Choose a timer length between 1 second and 24 hours.');
          return;
        }
        const totalSeconds = Math.round(minutes * 60 + seconds);
        if (totalSeconds < 1) {
          showError('Choose a timer length of at least 1 second.');
          return;
        }
        const timerLink = document.querySelector('#timer-link')?.value || '';
        payload = {
          title,
          kind: 'timer',
          dueAt: new Date(Date.now() + totalSeconds * 1000).toISOString(),
          link: timerLink ? linkParts(timerLink) : null,
        };
      } else {
        const title = document.querySelector('#reminder-title')?.value.trim() || '';
        const local = document.querySelector('#reminder-when')?.value || '';
        const dueAt = isoFromLocal(local);
        if (!title) {
          showError('Give this reminder a name.');
          return;
        }
        if (!dueAt || new Date(dueAt).getTime() <= Date.now() + 250) {
          showError('Choose a date and time in the future.');
          return;
        }
        const selectedLink = document.querySelector('#reminder-link')?.value || '';
        payload = {
          title,
          kind: 'reminder',
          dueAt,
          link: selectedLink ? linkParts(selectedLink) : null,
        };
      }
      if (submit) submit.disabled = true;
      try {
        const data = await api('/api/reminders', { method: 'POST', body: payload });
        if (data?.reminder) state.reminders.reminders.push(data.reminder);
        if (kind === 'reminder') {
          const titleInput = document.querySelector('#reminder-title');
          if (titleInput) titleInput.value = '';
          showToast(`Reminder set for ${formatDue(payload.dueAt)}.`);
        } else {
          const titleInput = document.querySelector('#timer-title');
          if (titleInput) titleInput.value = '';
          showToast('Countdown timer started.');
        }
        refreshReminders();
        updateRemindersDom();
        if (submit) submit.focus({ preventScroll: true });
      } catch (error) {
        showError(error?.message || 'Could not save that reminder. Try again.');
      } finally {
        if (submit && submit.isConnected) submit.disabled = false;
      }
    });
  }
  Promise.all([state.launcher.loaded ? Promise.resolve() : loadLauncher(), ensureHub()]).then(() => fillReminderLinkOptions()).catch(() => {});
  updateRemindersDom();
  syncTickTimer();
  requestAnimationFrame(() => {
    if (state.reminders.focusId) {
      const focused = document.querySelector(`.reminder-item[data-reminder-id="${CSS.escape(state.reminders.focusId)}"]`);
      if (focused) focused.scrollIntoView({ block: 'center' });
    }
  });
}

export function initReminders() {
  if (initialized) return;
  initialized = true;
  Promise.all([loadLauncher(), ensureHub()]).then(() => fillReminderLinkOptions()).catch(() => {});
  window.addEventListener('beast:reminders-changed', () => {
    refreshReminders();
  });
  window.addEventListener('beast:reminder-focus', (event) => {
    const id = event instanceof CustomEvent && typeof event.detail === 'string' ? event.detail : '';
    if (!id) return;
    state.reminders.focusId = id;
    refreshReminders().then(() => {
      if (state.route === 'reminders') {
        import('./views.js').then((module) => module.renderView()).catch(() => {});
      }
    });
  });
  refreshReminders();
  refreshTimer = setInterval(() => {
    if (!document.hidden) refreshReminders();
  }, 10000);
  window.addEventListener('hashchange', syncTickTimer);
  document.addEventListener('visibilitychange', () => {
    syncTickTimer();
    if (document.visibilityState === 'visible') refreshReminders();
  });
  window.addEventListener('beforeunload', stopTimers);
  updateReminderBadge();
}
