/* Reminders and countdown timers: local storage, upcoming/finished lists, editing, history cleanup, and links into beast. */

import { state, api, showToast, openBaseModal, closeBaseModal, openConfirm, normalizeAppSettings, markSettingsWrite } from './core.js';
import { esc, icon, pad2, dateTimeLocalValue, isoFromLocal } from './utils.js';
import { loadLauncher } from './launcher.js';
import { ensureHub } from './hub.js';

let tickTimer = null;
let refreshTimer = null;
let initialized = false;
let busyIds = new Set();
let selectedFinished = new Set();
let historyBusy = false;
let apiSnoozeMinutes = null;
let savingSnooze = false;

const RECURRENCE_OPTIONS = [
  ['none', 'Does not repeat'],
  ['daily', 'Every day'],
  ['weekly', 'Every week'],
  ['monthly', 'Every month'],
];
const RECURRENCE_LABELS = { none: 'Does not repeat', daily: 'Daily', weekly: 'Weekly', monthly: 'Monthly' };

function normalizeSnoozeMinutes(value, fallback = 10) {
  const number = Number(value);
  return Number.isFinite(number) && number >= 1 && number <= 1440 ? Math.round(number) : fallback;
}

function settingsSnoozeMinutes() {
  const settings = normalizeAppSettings(state.library.settings);
  return normalizeSnoozeMinutes(settings.reminderSnoozeMinutes, 10);
}

function currentSnoozeMinutes() {
  const fallback = settingsSnoozeMinutes();
  return apiSnoozeMinutes === null ? fallback : normalizeSnoozeMinutes(apiSnoozeMinutes, fallback);
}

function snoozeLabel(minutes) {
  const total = normalizeSnoozeMinutes(minutes, 10);
  const hours = Math.floor(total / 60);
  const rest = total % 60;
  if (hours && rest) return `${hours} hr ${rest} min`;
  if (hours) return `${hours} hr`;
  return `${rest} min`;
}

function reminderSnoozeSettingMarkup() {
  const minutes = currentSnoozeMinutes();
  return `<form id="reminder-snooze-form" class="reminder-snooze-setting" aria-label="Snooze length setting" novalidate>
    <label class="reminder-snooze-label" for="reminder-snooze-minutes">Snooze length</label>
    <div class="reminder-snooze-controls">
      <input id="reminder-snooze-minutes" type="number" min="1" max="1440" step="1" inputmode="numeric" value="${minutes}" aria-describedby="reminder-snooze-help" />
      <span class="reminder-snooze-unit">min</span>
      <button type="submit" class="btn btn-outline btn-small" id="reminder-snooze-save">Save</button>
    </div>
    <span class="field-help reminder-snooze-help" id="reminder-snooze-help">1–1440 minutes. Used for Snooze buttons and Windows toast alerts.</span>
    <span class="field-status reminder-snooze-status" id="reminder-snooze-status" role="status" aria-live="polite"></span>
  </form>`;
}

function syncSnoozeControl() {
  const input = document.querySelector('#reminder-snooze-minutes');
  if (!input || savingSnooze || document.activeElement === input) return;
  input.value = String(currentSnoozeMinutes());
}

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

function formatDuration(seconds) {
  const total = Math.max(0, Math.round(Number(seconds) || 0));
  if (!total) return '0 seconds';
  const hours = Math.floor(total / 3600);
  const minutes = Math.floor((total % 3600) / 60);
  const secs = total % 60;
  const parts = [];
  if (hours) parts.push(`${hours}h`);
  if (minutes) parts.push(`${minutes}m`);
  if (secs || !parts.length) parts.push(`${secs}s`);
  return parts.join(' ');
}

function durationParts(seconds) {
  const total = Math.min(86400, Math.max(1, Math.round(Number(seconds) || 1)));
  return { minutes: Math.floor(total / 60), seconds: total % 60 };
}

function reminderDurationSeconds(reminder) {
  const saved = Number(reminder?.durationSeconds);
  if (Number.isFinite(saved) && saved >= 1) return Math.min(86400, Math.round(saved));
  const due = new Date(reminder?.dueAt).getTime();
  const created = new Date(reminder?.createdAt || 0).getTime();
  if (Number.isFinite(due) && Number.isFinite(created) && due > created) {
    return Math.min(86400, Math.max(1, Math.round((due - created) / 1000)));
  }
  return 60;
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

function overdueElapsedText(dueAt, now = Date.now()) {
  const diff = now - new Date(dueAt).getTime();
  if (!Number.isFinite(diff) || diff < 1000) return '';
  const total = Math.floor(diff / 1000);
  if (total < 60) return `${total}s`;
  const minutes = Math.floor(total / 60);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) {
    const restMinutes = minutes % 60;
    return restMinutes ? `${hours}h ${restMinutes}m` : `${hours}h`;
  }
  const days = Math.floor(hours / 24);
  const restHours = hours % 24;
  return restHours ? `${days}d ${restHours}h` : `${days}d`;
}

function countdownDisplayText(dueAt, now = Date.now()) {
  const diff = new Date(dueAt).getTime() - now;
  if (!Number.isFinite(diff)) return '';
  if (diff > 0) return countdownText(dueAt, now);
  const elapsed = overdueElapsedText(dueAt, now);
  return elapsed ? `Overdue by ${elapsed}` : 'Due now';
}

function isOverdue(reminder, now = Date.now()) {
  if (reminder?.status !== 'upcoming') return false;
  const due = new Date(reminder.dueAt).getTime();
  return Number.isFinite(due) && due < now;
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

function setLinkSelectValue(select, selected, { keepMissing = false } = {}) {
  if (!select) return;
  select.innerHTML = linkOptionsMarkup(selected);
  if (!selected) {
    select.value = '';
    return;
  }
  if (Array.from(select.options).some((option) => option.value === selected)) {
    select.value = selected;
    return;
  }
  if (keepMissing) {
    const option = document.createElement('option');
    option.value = selected;
    option.textContent = 'Linked item no longer exists';
    option.disabled = true;
    option.selected = true;
    select.appendChild(option);
    select.value = selected;
  } else {
    select.value = '';
  }
}

function fillReminderLinkOptions() {
  for (const id of ['#reminder-link', '#timer-link']) {
    const select = document.querySelector(id);
    if (!select) continue;
    let current = select.value;
    if (!current && id === '#reminder-link' && state.pendingReminderLink) current = state.pendingReminderLink;
    setLinkSelectValue(select, current);
  }
  if (state.pendingReminderLink && document.querySelector('#reminder-link')) {
    state.pendingReminderLink = '';
  }
}

function recurrenceOptionsMarkup(selected = 'none') {
  const value = RECURRENCE_OPTIONS.some(([id]) => id === selected) ? selected : 'none';
  return RECURRENCE_OPTIONS.map(([id, label]) => `<option value="${id}"${value === id ? ' selected' : ''}>${esc(label)}</option>`).join('');
}

function finishedReminders(all = state.reminders.reminders || []) {
  return all.filter((reminder) => reminder.status !== 'upcoming');
}

function pruneSelection() {
  const finishedIds = new Set(finishedReminders().map((reminder) => reminder.id));
  for (const id of Array.from(selectedFinished)) {
    if (!finishedIds.has(id)) selectedFinished.delete(id);
  }
}

function reminderItemMarkup(reminder) {
  const isUpcoming = reminder.status === 'upcoming';
  const focused = state.reminders.focusId === reminder.id;
  const linked = linkInfo(reminder.link);
  const kindLabel = reminder.kind === 'timer' ? 'Timer' : 'Reminder';
  const overdue = isOverdue(reminder);
  const missed = isUpcoming && Boolean(reminder.missedAt);
  const busy = busyIds.has(reminder.id);
  const snoozeText = snoozeLabel(currentSnoozeMinutes());
  const repeatLabel = reminder.kind !== 'timer' && reminder.recurrence && reminder.recurrence !== 'none'
    ? RECURRENCE_LABELS[reminder.recurrence] || ''
    : '';
  const selected = selectedFinished.has(reminder.id);
  const selectMarkup = !isUpcoming
    ? `<label class="reminder-select" title="Select this finished reminder">
        <input type="checkbox" data-reminder-select data-reminder-id="${esc(reminder.id)}" aria-label="Select ${reminder.status === 'completed' ? 'completed' : 'dismissed'} reminder: ${esc(reminder.title)}"${selected ? ' checked' : ''} />
      </label>`
    : '';
  const actionButtons = isUpcoming
    ? `<button type="button" class="btn btn-quiet btn-small" data-reminder-action="edit" data-reminder-id="${esc(reminder.id)}" aria-label="Edit ${kindLabel.toLowerCase()}: ${esc(reminder.title)}"${busy ? ' disabled' : ''}>${icon('pencil', 13)} Edit</button>
       <button type="button" class="btn btn-quiet btn-small" data-reminder-action="snooze" data-reminder-id="${esc(reminder.id)}" aria-label="Snooze ${esc(reminder.title)} for ${esc(snoozeText)}"${busy ? ' disabled' : ''}>${icon('clock', 13)} Snooze ${esc(snoozeText)}</button>
       <button type="button" class="btn btn-accent btn-small" data-reminder-action="done" data-reminder-id="${esc(reminder.id)}"${busy ? ' disabled' : ''}>${icon('check', 13)} Done</button>
       <button type="button" class="btn btn-quiet btn-small" data-reminder-action="dismiss" data-reminder-id="${esc(reminder.id)}"${busy ? ' disabled' : ''}>Dismiss</button>`
    : `<button type="button" class="btn btn-quiet btn-small" data-reminder-action="edit" data-reminder-id="${esc(reminder.id)}" aria-label="Edit ${kindLabel.toLowerCase()}: ${esc(reminder.title)}"${busy ? ' disabled' : ''}>${icon('pencil', 13)} Edit</button>
       <button type="button" class="btn btn-outline btn-small" data-reminder-action="reopen" data-reminder-id="${esc(reminder.id)}"${busy ? ' disabled' : ''}>${icon('refresh', 13)} Reopen</button>`;
  return `<article class="reminder-item${focused ? ' is-focused' : ''}${!isUpcoming ? ' is-finished' : ''}${overdue ? ' is-overdue' : ''}${missed ? ' is-missed' : ''}" data-reminder-id="${esc(reminder.id)}" data-reminder-status="${esc(reminder.status)}" data-reminder-item-kind="${esc(reminder.kind)}"${overdue ? ' data-overdue="true"' : ''}${missed ? ' data-missed="true"' : ''}>
    ${selectMarkup}
    <div class="reminder-item-main">
      <span class="reminder-item-icon" aria-hidden="true">${icon(reminder.kind === 'timer' ? 'timer' : 'bell', 17)}</span>
      <div class="reminder-item-copy">
        <div class="reminder-item-title-row">
          <h3>${esc(reminder.title)}</h3>
          <span class="reminder-kind">${kindLabel}</span>
          ${reminder.kind === 'timer' ? `<span class="reminder-duration-tag">${esc(formatDuration(reminderDurationSeconds(reminder)))}</span>` : ''}
          ${repeatLabel ? `<span class="reminder-repeat-tag">${esc(repeatLabel)}</span>` : ''}
          ${missed ? `<span class="reminder-missed-tag" data-reminder-missed title="This reminder came due while Beast was closed.">Missed while closed</span>` : ''}
          <span class="reminder-overdue-tag" data-reminder-overdue${overdue ? '' : ' hidden'}>Overdue</span>
        </div>
        ${reminder.description ? `<p class="reminder-description">${esc(reminder.description)}</p>` : ''}
        <p class="reminder-meta">
          ${
            isUpcoming
              ? `<span>${esc(formatDue(reminder.dueAt))}</span><span class="reminder-countdown${overdue ? ' is-overdue' : ''}" data-reminder-countdown data-due="${esc(reminder.dueAt)}">${esc(countdownDisplayText(reminder.dueAt))}</span>`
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

function historyToolbarMarkup(finished) {
  const selectedCount = finished.filter((reminder) => selectedFinished.has(reminder.id)).length;
  return `<div class="reminder-history-bar" data-reminder-history-bar role="group" aria-label="Finished reminder actions">
    <label class="reminder-select-all">
      <input type="checkbox" data-reminder-select-all aria-label="Select all finished reminders"${finished.length && selectedCount === finished.length ? ' checked' : ''}${finished.length ? '' : ' disabled'} />
      <span>Select all finished</span>
    </label>
    <div class="reminder-history-actions">
      <button type="button" class="btn btn-quiet btn-small" data-reminder-delete-selected${selectedCount ? '' : ' disabled'}>${icon('trash', 13)} Delete selected<span data-delete-selected-count>${selectedCount ? ` (${selectedCount})` : ''}</span></button>
      <button type="button" class="btn btn-quiet btn-small reminder-clear-btn" data-reminder-clear-finished${finished.length ? '' : ' disabled'}>Clear finished<span data-clear-finished-count>${finished.length ? ` (${finished.length})` : ''}</span></button>
    </div>
  </div>`;
}

function reminderListsMarkup() {
  const all = state.reminders.reminders || [];
  pruneSelection();
  const upcoming = all.filter((reminder) => reminder.status === 'upcoming').sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  const completed = all.filter((reminder) => reminder.status === 'completed').sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const dismissed = all.filter((reminder) => reminder.status === 'dismissed').sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  const finished = [...completed, ...dismissed];
  if (!state.reminders.loaded && !all.length) {
    return `<p class="reminder-empty">Loading reminders…</p>`;
  }
  const missedUpcoming = upcoming.filter((reminder) => Boolean(reminder.missedAt));
  const missedCount = missedUpcoming.length;
  const missedNoun = missedCount === 1 ? 'reminder' : 'reminders';
  const missedIt = missedCount === 1 ? 'it' : 'them';
  const missedBanner = missedCount
    ? `<div class="reminder-missed-banner" role="note" data-reminder-missed-banner>
        <span class="reminder-missed-banner-icon" aria-hidden="true">${icon('alert', 17)}</span>
        <span><strong>${missedCount} ${missedNoun} came due while Beast was closed.</strong> Review ${missedIt} below, or snooze or mark ${missedIt} done.</span>
      </div>`
    : '';
  return `${state.reminders.error ? `<p class="form-error" role="alert">${esc(state.reminders.error)} <button type="button" class="link-btn" data-reminder-refresh>Try again</button></p>` : ''}
    ${missedBanner}
    ${reminderListSection('Upcoming', upcoming, 'Nothing scheduled yet. Set a reminder or start a timer to see it here.', 'upcoming')}
    <div class="reminder-history" data-reminder-history>
      ${finished.length ? historyToolbarMarkup(finished) : ''}
      ${reminderListSection('Completed', completed, 'Finished reminders will collect here.', 'completed')}
      ${reminderListSection('Dismissed', dismissed, 'Dismissed reminders will stay here until you reopen them.', 'dismissed')}
    </div>`;
}

export function remindersMarkup() {
  const kind = state.reminders.formKind === 'timer' ? 'timer' : 'reminder';
  const upcomingCount = (state.reminders.reminders || []).filter((item) => item.status === 'upcoming').length;
  return `<section class="scene reminders-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Reminders</span><span class="scene-count" id="reminders-scene-count">${upcomingCount ? `${upcomingCount} upcoming` : 'Nothing scheduled'}</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
    </header>
    <p class="reminders-lede">Set a reminder for a chosen date and time, repeat it daily, weekly, or monthly, or start a countdown timer. Edit any reminder later, and clean up finished history with Undo if you change your mind.</p>
    <div class="reminders-run-note" role="note">
      ${icon('bell', 17)}
      <span><strong>Reminders run while beast is open or hidden in the Windows tray.</strong> If you choose Quit, beast fully exits and reminders stop until you open it again.</span>
    </div>
    ${reminderSnoozeSettingMarkup()}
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
              <span class="field-label">Details <span class="opt">Optional</span></span>
              <textarea id="reminder-description" rows="2" maxlength="600" placeholder="Notes, context, or a checklist"></textarea>
            </label>
            <label class="field">
              <span class="field-label">Date and time</span>
              <input id="reminder-when" type="datetime-local" value="${defaultReminderValue()}" min="${dateTimeLocalValue(new Date())}" />
            </label>
            <label class="field">
              <span class="field-label">Repeat</span>
              <select id="reminder-recurrence">${recurrenceOptionsMarkup('none')}</select>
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
            <label class="field">
              <span class="field-label">Details <span class="opt">Optional</span></span>
              <textarea id="timer-description" rows="2" maxlength="600" placeholder="What is this timer for?"></textarea>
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

function syncHistoryControls(root = document) {
  pruneSelection();
  const finished = finishedReminders();
  const selectedCount = finished.filter((reminder) => selectedFinished.has(reminder.id)).length;
  const all = state.reminders.reminders || [];
  root.querySelectorAll('[data-reminder-select]').forEach((input) => {
    const item = all.find((reminder) => reminder.id === input.dataset.reminderId);
    if (!item || item.status === 'upcoming') return;
    input.checked = selectedFinished.has(item.id);
  });
  const selectAll = root.querySelector('[data-reminder-select-all]');
  if (selectAll) {
    selectAll.disabled = finished.length === 0 || historyBusy;
    selectAll.checked = finished.length > 0 && selectedCount === finished.length;
    selectAll.indeterminate = selectedCount > 0 && selectedCount < finished.length;
  }
  const deleteButton = root.querySelector('[data-reminder-delete-selected]');
  if (deleteButton) {
    deleteButton.disabled = selectedCount === 0 || historyBusy;
    const count = deleteButton.querySelector('[data-delete-selected-count]');
    if (count) count.textContent = selectedCount ? ` (${selectedCount})` : '';
  }
  const clearButton = root.querySelector('[data-reminder-clear-finished]');
  if (clearButton) {
    clearButton.disabled = finished.length === 0 || historyBusy;
    const count = clearButton.querySelector('[data-clear-finished-count]');
    if (count) count.textContent = finished.length ? ` (${finished.length})` : '';
  }
}

function updateRemindersDom() {
  const lists = document.querySelector('#reminders-lists');
  if (lists) lists.innerHTML = reminderListsMarkup();
  const sceneCount = document.querySelector('#reminders-scene-count');
  const upcomingCount = (state.reminders.reminders || []).filter((item) => item.status === 'upcoming').length;
  if (sceneCount) sceneCount.textContent = upcomingCount ? `${upcomingCount} upcoming` : 'Nothing scheduled';
  syncHistoryControls();
  updateReminderBadge();
  updateCountdowns();
}

function updateCountdowns() {
  const now = Date.now();
  document.querySelectorAll('[data-reminder-countdown]').forEach((element) => {
    const due = element.dataset.due;
    const dueMs = new Date(due).getTime();
    const overdue = Number.isFinite(dueMs) && dueMs < now;
    const text = countdownDisplayText(due, now);
    element.textContent = text;
    element.classList.toggle('is-due', text === 'Due now');
    element.classList.toggle('is-overdue', overdue);
    const item = element.closest('.reminder-item');
    if (!item) return;
    const isUpcoming = item.dataset.reminderStatus === 'upcoming';
    const showOverdue = isUpcoming && overdue;
    item.classList.toggle('is-overdue', showOverdue);
    if (showOverdue) item.dataset.overdue = 'true';
    else delete item.dataset.overdue;
    const tag = item.querySelector('[data-reminder-overdue]');
    if (tag) tag.hidden = !showOverdue;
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
    const reported = Number(data.snoozeMinutes);
    apiSnoozeMinutes = Number.isFinite(reported) && reported >= 1 && reported <= 1440 ? Math.round(reported) : null;
    syncSnoozeControl();
  } catch (error) {
    state.reminders.loaded = true;
    state.reminders.error = error?.message || 'Could not load reminders.';
    if (!silent) showToast(state.reminders.error, { duration: 6000 });
  }
  updateRemindersDom();
}

function updateReminderInState(updated) {
  if (!updated?.id) return;
  const index = state.reminders.reminders.findIndex((item) => item.id === updated.id);
  if (index >= 0) state.reminders.reminders[index] = updated;
  else state.reminders.reminders.push(updated);
}

async function runAction(id, action, button) {
  if (!id || busyIds.has(id)) return;
  const snoozeFor = action === 'snooze' ? currentSnoozeMinutes() : 0;
  busyIds.add(id);
  if (button) button.disabled = true;
  try {
    const data = await api(`/api/reminders/${encodeURIComponent(id)}/action`, {
      method: 'POST',
      body: action === 'snooze' ? { action, minutes: snoozeFor } : { action },
    });
    const updated = data?.reminder;
    if (updated) {
      const index = state.reminders.reminders.findIndex((item) => item.id === updated.id);
      if (index >= 0) state.reminders.reminders[index] = updated;
      else state.reminders.reminders.push(updated);
      updateRemindersDom();
    }
    const messages = {
      done: 'Marked as done.',
      dismiss: 'Reminder dismissed.',
      snooze: `Snoozed for ${snoozeLabel(snoozeFor)}.`,
      reopen: 'Reminder reopened.',
    };
    let message = messages[action] || 'Reminder updated.';
    let duration = 4500;
    if (action === 'done' && updated?.status === 'upcoming') {
      message = `Done. Next reminder set for ${formatDue(updated.dueAt)}.`;
      duration = 6500;
    } else if (action === 'reopen' && updated?.dueAt) {
      message = `Reminder reopened for ${formatDue(updated.dueAt)}.`;
    }
    showToast(message, { duration });
    refreshReminders();
  } catch (error) {
    showToast(error?.message || 'Could not update that reminder.', { duration: 6000 });
  } finally {
    busyIds.delete(id);
    if (button && button.isConnected) button.disabled = false;
  }
}

function editModalMarkup(reminder) {
  const isTimer = reminder.kind === 'timer';
  const isFinished = reminder.status !== 'upcoming';
  const kindLabel = isTimer ? 'Timer' : 'Reminder';
  const initialDueLocal = dateTimeLocalValue(new Date(reminder.dueAt));
  const initialLink = linkValue(reminder.link);
  const recurrence = reminder.recurrence && RECURRENCE_OPTIONS.some(([id]) => id === reminder.recurrence) ? reminder.recurrence : 'none';
  const durationSeconds = isTimer ? reminderDurationSeconds(reminder) : 0;
  const parts = durationParts(durationSeconds);
  const locked = isFinished ? ' disabled' : '';
  const lockedLabel = isTimer ? 'time, link, and timer length are' : 'time and link are';
  const finishedNote = isFinished
    ? `<p class="reminder-edit-note" role="note">${icon('alert', 16)}<span><strong>Finished ${kindLabel.toLowerCase()}:</strong> ${lockedLabel} locked. Choose <strong>Reopen</strong> first to change them. You can still edit the title and details${isTimer ? '' : ', and repeat schedule'}.</span></p>`
    : '';
  const dueField = `<label class="field">
      <span class="field-label">${isTimer ? 'Due date and time' : 'Date and time'}</span>
      <input id="reminder-edit-due" type="datetime-local" value="${esc(initialDueLocal)}"${locked} />
      <span class="field-help">${isTimer ? 'Changing only the date and time keeps the saved timer length. Editing the timer length restarts the countdown from now.' : 'Changing the date or time clears the old notification so it can alert again at the new time.'}</span>
    </label>`;
  const recurrenceField = !isTimer
    ? `<label class="field">
        <span class="field-label">Repeat</span>
        <select id="reminder-edit-recurrence">${recurrenceOptionsMarkup(recurrence)}</select>
        <span class="field-help">Recurring reminders stay upcoming. Pressing Done moves the reminder to its next occurrence.</span>
      </label>`
    : '';
  const timerLengthField = isTimer
    ? `<div class="field">
        <span class="field-label">Timer length</span>
        <div class="reminder-duration-grid">
          <label class="field">
            <span class="field-label">Minutes</span>
            <input id="reminder-edit-minutes" type="number" min="0" max="1440" step="1" value="${parts.minutes}" inputmode="numeric"${locked} />
          </label>
          <label class="field">
            <span class="field-label">Seconds</span>
            <input id="reminder-edit-seconds" type="number" min="0" max="59" step="1" value="${parts.seconds}" inputmode="numeric"${locked} />
          </label>
        </div>
        <span class="field-help">${isFinished ? 'Reopen this timer first to change its length.' : 'Changing the length restarts the countdown from now and sets a new due time.'}</span>
      </div>`
    : '';
  return `<section class="modal sheet-modal reminder-edit-modal" role="dialog" aria-modal="true" aria-labelledby="reminder-edit-heading">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Edit <span class="eyebrow-slash">/</span> ${kindLabel}</p>
        <h2 class="sheet-title" id="reminder-edit-heading">Edit ${kindLabel.toLowerCase()}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close edit dialog">${icon('close', 18)}</button>
    </header>
    <form id="reminder-edit-form" class="reminder-edit-form" novalidate>
      <div class="sheet-body reminder-edit-body">
        ${finishedNote}
        <p class="reminder-edit-status" id="reminder-edit-status">${isFinished ? `${reminder.status === 'completed' ? 'Completed' : 'Dismissed'} · ${esc(formatFinished(reminder))}` : `Due ${esc(formatDue(reminder.dueAt))}`}</p>
        <label class="field">
          <span class="field-label">Title</span>
          <input id="reminder-edit-name" type="text" maxlength="120" autocomplete="off" value="${esc(reminder.title)}" />
        </label>
        <label class="field">
          <span class="field-label">Details <span class="opt">Optional</span></span>
          <textarea id="reminder-edit-description" rows="3" maxlength="600" placeholder="Notes, context, or a checklist">${esc(reminder.description || '')}</textarea>
        </label>
        ${!isTimer ? dueField + recurrenceField : dueField + timerLengthField}
        <label class="field">
          <span class="field-label">Link to something in beast <span class="opt">Optional</span></span>
          <select id="reminder-edit-link"${locked}>${linkOptionsMarkup(initialLink)}</select>
          <span class="field-help">${isFinished ? 'Reopen this reminder first to change its link.' : 'Link a saved item, opening shelf, project, or game.'}</span>
        </label>
        <p class="form-error" id="reminder-edit-error" role="alert" hidden></p>
      </div>
      <footer class="sheet-foot">
        <span class="foot-note">Saved on this device.</span>
        <div class="foot-actions">
          <button type="button" class="btn btn-outline btn-small" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent btn-small" id="reminder-edit-save">${icon('check', 14)} Save changes</button>
        </div>
      </footer>
    </form>
  </section>`;
}

function openEditReminder(id, trigger) {
  const reminder = (state.reminders.reminders || []).find((item) => item.id === id);
  if (!reminder) {
    showToast('That reminder no longer exists.', { duration: 5500 });
    refreshReminders();
    return;
  }
  const isTimer = reminder.kind === 'timer';
  const isFinished = reminder.status !== 'upcoming';
  const kindLabel = isTimer ? 'Timer' : 'Reminder';
  const initialTitle = reminder.title;
  const initialDescription = reminder.description || '';
  const initialDueLocal = dateTimeLocalValue(new Date(reminder.dueAt));
  const initialRecurrence = reminder.recurrence && reminder.recurrence !== 'none' ? reminder.recurrence : 'none';
  const initialLink = linkValue(reminder.link);
  const initialDuration = isTimer ? reminderDurationSeconds(reminder) : 0;

  openBaseModal({
    kind: 'reminder-edit',
    html: editModalMarkup(reminder),
    trigger: trigger || null,
    initialFocus: '#reminder-edit-name',
    onReady: (layer, signal, modal) => {
      const form = layer.querySelector('#reminder-edit-form');
      const errorElement = layer.querySelector('#reminder-edit-error');
      const saveButton = layer.querySelector('#reminder-edit-save');
      const nameInput = layer.querySelector('#reminder-edit-name');
      const descriptionInput = layer.querySelector('#reminder-edit-description');
      const dueInput = layer.querySelector('#reminder-edit-due');
      const recurrenceInput = layer.querySelector('#reminder-edit-recurrence');
      const minutesInput = layer.querySelector('#reminder-edit-minutes');
      const secondsInput = layer.querySelector('#reminder-edit-seconds');
      const linkSelect = layer.querySelector('#reminder-edit-link');

      if (linkSelect) setLinkSelectValue(linkSelect, initialLink, { keepMissing: true });
      const showError = (message) => {
        if (!errorElement) return;
        errorElement.textContent = message;
        errorElement.hidden = !message;
      };
      const clearError = () => showError('');

      [nameInput, descriptionInput, dueInput, recurrenceInput, minutesInput, secondsInput, linkSelect].forEach((input) => {
        input?.addEventListener('input', clearError, { signal });
        input?.addEventListener('change', clearError, { signal });
      });

      form?.addEventListener(
        'submit',
        async (event) => {
          event.preventDefault();
          if (modal.busy) return;
          clearError();
          const title = nameInput?.value.trim() || '';
          if (!title) {
            showError('Give this reminder a name.');
            nameInput?.focus();
            return;
          }
          const description = descriptionInput?.value.trim() || '';
          const payload = {};
          if (title !== initialTitle) payload.title = title;
          if (description !== initialDescription.trim()) payload.description = description;

          if (isFinished) {
            if (!isTimer && recurrenceInput && recurrenceInput.value !== initialRecurrence) {
              payload.recurrence = recurrenceInput.value;
            }
            if (!Object.keys(payload).length) {
              closeBaseModal();
              return;
            }
          } else {
            if (!isTimer && recurrenceInput && recurrenceInput.value !== initialRecurrence) {
              payload.recurrence = recurrenceInput.value;
            }
            if (linkSelect && linkSelect.value !== initialLink) {
              payload.link = linkSelect.value ? linkParts(linkSelect.value) : null;
            }
            if (isTimer) {
              const minutes = Number(minutesInput?.value);
              const seconds = Number(secondsInput?.value);
              if (!Number.isFinite(minutes) || !Number.isFinite(seconds) || minutes < 0 || seconds < 0 || minutes > 1440 || seconds > 59) {
                showError('Choose a timer length between 1 second and 24 hours.');
                minutesInput?.focus();
                return;
              }
              const totalSeconds = Math.round(minutes * 60 + seconds);
              if (totalSeconds < 1 || totalSeconds > 86400) {
                showError('Choose a timer length between 1 second and 24 hours.');
                minutesInput?.focus();
                return;
              }
              const dueLocal = dueInput?.value || '';
              const dueChanged = dueLocal !== initialDueLocal;
              if (totalSeconds !== initialDuration) {
                payload.durationSeconds = totalSeconds;
              } else if (dueChanged) {
                const dueAt = isoFromLocal(dueLocal);
                if (!dueAt || new Date(dueAt).getTime() <= Date.now() + 250) {
                  showError('Choose a date and time in the future.');
                  dueInput?.focus();
                  return;
                }
                payload.dueAt = dueAt;
              }
            } else {
              const dueLocal = dueInput?.value || '';
              if (dueLocal !== initialDueLocal) {
                const dueAt = isoFromLocal(dueLocal);
                if (!dueAt || new Date(dueAt).getTime() <= Date.now() + 250) {
                  showError('Choose a date and time in the future.');
                  dueInput?.focus();
                  return;
                }
                payload.dueAt = dueAt;
              }
            }
            if (!Object.keys(payload).length) {
              closeBaseModal();
              return;
            }
          }

          modal.busy = true;
          if (saveButton) saveButton.disabled = true;
          try {
            const data = await api(`/api/reminders/${encodeURIComponent(id)}`, {
              method: 'PATCH',
              body: payload,
            });
            const updated = data?.reminder || { ...reminder, ...payload };
            updateReminderInState(updated);
            const durationRestarted = payload.durationSeconds !== undefined;
            const rescheduled = payload.dueAt !== undefined;
            closeBaseModal({ restoreFocus: false });
            updateRemindersDom();
            await refreshReminders();
            const focusTarget = document.querySelector(`.reminder-item[data-reminder-id="${CSS.escape(id)}"] [data-reminder-action="edit"]`);
            if (focusTarget) focusTarget.focus({ preventScroll: true });
            else document.querySelector('#main')?.focus({ preventScroll: true });
            let message = `${kindLabel} updated.`;
            if (durationRestarted) message = `Timer updated and restarted for ${formatDuration(payload.durationSeconds)}.`;
            else if (rescheduled) message = `${kindLabel} rescheduled for ${formatDue(updated.dueAt)}.`;
            else if (payload.recurrence !== undefined && payload.title === undefined && payload.description === undefined) message = 'Repeat schedule updated.';
            showToast(message, { duration: durationRestarted ? 6000 : 4500 });
          } catch (error) {
            modal.busy = false;
            if (saveButton) saveButton.disabled = false;
            showError(error?.message || 'Could not save changes. Try again.');
          }
        },
        { signal }
      );
    },
  });
}

async function restoreDeleted(deleted) {
  if (!Array.isArray(deleted) || !deleted.length) return;
  try {
    const data = await api('/api/reminders/restore', {
      method: 'POST',
      body: { reminders: deleted },
    });
    const restored = Array.isArray(data?.restored) ? data.restored : [];
    await refreshReminders();
    if (!restored.length) {
      showToast('Nothing was restored. Those reminders may already be back, or the list is full.', { duration: 6500 });
    } else if (restored.length < deleted.length) {
      showToast(`Restored ${restored.length} of ${deleted.length} reminders.`, { duration: 6000 });
    } else {
      showToast(`Restored ${restored.length} finished ${restored.length === 1 ? 'reminder' : 'reminders'}.`, { duration: 5000 });
    }
  } catch (error) {
    showToast(error?.message || 'Could not restore those reminders.', { duration: 6500 });
  }
}

async function deleteFinishedIds(ids) {
  const unique = Array.from(new Set(ids.filter(Boolean)));
  if (!unique.length || historyBusy) return;
  historyBusy = true;
  syncHistoryControls();
  try {
    const data = await api('/api/reminders/bulk-delete', {
      method: 'POST',
      body: { ids: unique },
    });
    const deleted = Array.isArray(data?.deleted) ? data.deleted : [];
    const skippedActive = Array.isArray(data?.skippedActive) ? data.skippedActive : [];
    const deletedIds = new Set(deleted.map((item) => item.id));
    if (deletedIds.size) {
      state.reminders.reminders = (state.reminders.reminders || []).filter((item) => !deletedIds.has(item.id));
      for (const id of deletedIds) selectedFinished.delete(id);
    }
    for (const id of skippedActive) selectedFinished.delete(id);
    updateRemindersDom();
    await refreshReminders();
    if (!deleted.length) {
      showToast(
        skippedActive.length
          ? 'No finished reminders were deleted. Active reminders were left unchanged.'
          : 'No finished reminders were deleted.',
        { duration: 6000 }
      );
      return;
    }
    let message = `Deleted ${deleted.length} finished ${deleted.length === 1 ? 'reminder' : 'reminders'}.`;
    if (skippedActive.length) {
      message += ` ${skippedActive.length} active ${skippedActive.length === 1 ? 'reminder was' : 'reminders were'} left scheduled.`;
    }
    showToast(message, {
      actionLabel: 'Undo',
      onAction: () => restoreDeleted(deleted),
      duration: 10000,
    });
  } finally {
    historyBusy = false;
    syncHistoryControls();
  }
}

function openDeleteFinishedConfirm(mode) {
  const all = state.reminders.reminders || [];
  const finished = finishedReminders(all);
  let targets;
  if (mode === 'clear') {
    targets = finished;
  } else {
    const wanted = new Set(Array.from(selectedFinished));
    targets = finished.filter((reminder) => wanted.has(reminder.id));
  }
  if (!targets.length) {
    showToast(mode === 'clear' ? 'There are no finished reminders to clear.' : 'Select one or more finished reminders first.');
    syncHistoryControls();
    return;
  }
  const completedCount = targets.filter((reminder) => reminder.status === 'completed').length;
  const dismissedCount = targets.filter((reminder) => reminder.status === 'dismissed').length;
  const counts = [
    completedCount ? `${completedCount} completed ${completedCount === 1 ? 'reminder' : 'reminders'}` : '',
    dismissedCount ? `${dismissedCount} dismissed ${dismissedCount === 1 ? 'reminder' : 'reminders'}` : '',
  ].filter(Boolean).join(' and ');
  const count = targets.length;
  const noun = count === 1 ? 'reminder' : 'reminders';
  const isClear = mode === 'clear';
  openConfirm({
    eyebrow: isClear ? 'Clear finished history' : 'Delete finished reminders',
    title: isClear ? `Clear all ${count} finished ${noun}?` : `Delete ${count} selected finished ${noun}?`,
    bodyHtml: `<p>This deletes ${esc(counts)} from your finished list. Upcoming reminders are not touched.</p><p>Press <strong>Undo</strong> in the message right after deleting to bring ${count === 1 ? 'it' : 'them'} back.</p>`,
    confirmLabel: isClear ? 'Clear finished' : 'Delete selected',
    cancelLabel: 'Keep them',
    danger: true,
    onConfirm: async () => {
      await deleteFinishedIds(targets.map((reminder) => reminder.id));
    },
  });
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
  const selectBox = target.closest('[data-reminder-select]');
  if (selectBox) {
    const id = selectBox.dataset.reminderId;
    const item = (state.reminders.reminders || []).find((reminder) => reminder.id === id);
    if (!id || !item || item.status === 'upcoming') {
      selectBox.checked = false;
      syncHistoryControls();
      return true;
    }
    if (selectBox.checked) selectedFinished.add(id);
    else selectedFinished.delete(id);
    syncHistoryControls();
    return true;
  }
  const selectAll = target.closest('[data-reminder-select-all]');
  if (selectAll) {
    const finished = finishedReminders();
    if (selectAll.checked) {
      for (const reminder of finished) selectedFinished.add(reminder.id);
    } else {
      selectedFinished.clear();
    }
    syncHistoryControls();
    return true;
  }
  if (target.closest('[data-reminder-delete-selected]')) {
    openDeleteFinishedConfirm('selected');
    return true;
  }
  if (target.closest('[data-reminder-clear-finished]')) {
    openDeleteFinishedConfirm('clear');
    return true;
  }
  const actionButton = target.closest('[data-reminder-action]');
  if (actionButton) {
    const id = actionButton.dataset.reminderId;
    const action = actionButton.dataset.reminderAction;
    if (action === 'edit') {
      openEditReminder(id, actionButton);
      return true;
    }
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
  const snoozeForm = document.querySelector('#reminder-snooze-form');
  if (snoozeForm) {
    const input = snoozeForm.querySelector('#reminder-snooze-minutes');
    const saveButton = snoozeForm.querySelector('#reminder-snooze-save');
    const statusElement = snoozeForm.querySelector('#reminder-snooze-status');
    const setSnoozeStatus = (message, kind = '') => {
      if (!statusElement) return;
      statusElement.textContent = message;
      statusElement.classList.toggle('is-warn', kind === 'warn');
      statusElement.classList.toggle('is-ok', kind === 'ok');
    };
    input?.addEventListener('input', () => {
      if (!savingSnooze) setSnoozeStatus('');
    });
    snoozeForm.addEventListener('submit', async (event) => {
      event.preventDefault();
      if (savingSnooze) return;
      const raw = String(input?.value ?? '').trim();
      const minutes = /^\d+$/.test(raw) ? Number(raw) : NaN;
      if (!Number.isInteger(minutes) || minutes < 1 || minutes > 1440) {
        setSnoozeStatus('Enter a whole number from 1 to 1440 minutes.', 'warn');
        input?.focus();
        return;
      }
      savingSnooze = true;
      if (saveButton) saveButton.disabled = true;
      if (input) input.disabled = true;
      setSnoozeStatus('Saving…');
      try {
        const data = await api('/api/settings', { method: 'PATCH', body: { reminderSnoozeMinutes: minutes } });
        markSettingsWrite();
        const rawSettings = data?.settings && typeof data.settings === 'object'
          ? { ...data.settings, reminderSnoozeMinutes: data.settings.reminderSnoozeMinutes ?? minutes }
          : { ...(state.library.settings || {}), reminderSnoozeMinutes: minutes };
        const normalized = normalizeAppSettings(rawSettings);
        state.library.settings = normalized;
        markSettingsWrite();
        const saved = normalizeSnoozeMinutes(normalized.reminderSnoozeMinutes, minutes);
        apiSnoozeMinutes = saved;
        if (input) input.value = String(saved);
        updateRemindersDom();
        setSnoozeStatus(`Saved. Snooze buttons use ${snoozeLabel(saved)}.`, 'ok');
        showToast(`Snooze length saved: ${snoozeLabel(saved)}.`);
      } catch (error) {
        setSnoozeStatus(error?.message || 'Could not save the snooze length.', 'warn');
      } finally {
        savingSnooze = false;
        if (input) input.disabled = false;
        if (saveButton && saveButton.isConnected) saveButton.disabled = false;
      }
    });
  }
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
        const description = document.querySelector('#timer-description')?.value.trim() || '';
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
          description,
          kind: 'timer',
          dueAt: new Date(Date.now() + totalSeconds * 1000).toISOString(),
          durationSeconds: totalSeconds,
          link: timerLink ? linkParts(timerLink) : null,
        };
      } else {
        const title = document.querySelector('#reminder-title')?.value.trim() || '';
        const description = document.querySelector('#reminder-description')?.value.trim() || '';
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
        const recurrence = document.querySelector('#reminder-recurrence')?.value || 'none';
        payload = {
          title,
          description,
          kind: 'reminder',
          dueAt,
          recurrence: RECURRENCE_OPTIONS.some(([id]) => id === recurrence) ? recurrence : 'none',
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
          const descriptionInput = document.querySelector('#reminder-description');
          if (descriptionInput) descriptionInput.value = '';
          const recurrenceInput = document.querySelector('#reminder-recurrence');
          if (recurrenceInput) recurrenceInput.value = 'none';
          const repeatNote = payload.recurrence && payload.recurrence !== 'none' ? ` Repeats ${payload.recurrence}.` : '';
          showToast(`Reminder set for ${formatDue(payload.dueAt)}.${repeatNote}`);
        } else {
          const titleInput = document.querySelector('#timer-title');
          if (titleInput) titleInput.value = '';
          const descriptionInput = document.querySelector('#timer-description');
          if (descriptionInput) descriptionInput.value = '';
          showToast(`Countdown timer started for ${formatDuration(payload.durationSeconds)}.`);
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
