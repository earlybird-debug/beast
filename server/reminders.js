/* Beast server module: reminders. Split from server.js; behavior preserved. */

import { once } from 'node:events';
import { readFile, rename, writeFile } from 'node:fs/promises';
import { randomBytes } from 'node:crypto';

import { HttpError, REMINDERS_FILE, SERVER_STARTED_AT_MS, SHELF_SLOTS, cleanLine, cleanText, isValidId, makeId, readStore, validIsoDate } from './core.js';
import { readHubStore } from './hub.js';
import { readLauncherStore } from './launcher.js';

/* ------------------------------------------------------------------ */
/* Reminders and timers store                                          */
/* ------------------------------------------------------------------ */

export let remindersQueue = Promise.resolve();
export const REMINDER_KINDS = new Set(['reminder', 'timer']);
export const REMINDER_STATUSES = new Set(['upcoming', 'completed', 'dismissed']);
export const REMINDER_RECURRENCES = new Set(['none', 'daily', 'weekly', 'monthly']);

export function advanceReminderDue(iso, recurrence, nowMs) {
  const due = new Date(iso);
  if (Number.isNaN(due.getTime())) return iso;
  const step = () => {
    if (recurrence === 'daily') due.setDate(due.getDate() + 1);
    else if (recurrence === 'weekly') due.setDate(due.getDate() + 7);
    else if (recurrence === 'monthly') {
      const day = due.getDate();
      due.setDate(1);
      due.setMonth(due.getMonth() + 1);
      const lastDay = new Date(due.getFullYear(), due.getMonth() + 1, 0).getDate();
      due.setDate(Math.min(day, lastDay));
    }
  };
  step();
  let guard = 0;
  while (due.getTime() <= nowMs && guard < 1000) {
    step();
    guard += 1;
  }
  return due.toISOString();
}

export function parseReminderLink(raw) {
  if (raw === null || raw === undefined || raw === '') return null;
  if (typeof raw !== 'object' || Array.isArray(raw)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, or game.');
  }
  const type = typeof raw.type === 'string' ? raw.type : '';
  if (!['item', 'shelf', 'launcher', 'project'].includes(type)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, game, or project.');
  }
  if (type === 'shelf') {
    const slot = Number(raw.id);
    if (!Number.isInteger(slot) || slot < 0 || slot >= SHELF_SLOTS) {
      throw new HttpError(400, 'Choose an opening shelf between 1 and 5.');
    }
    return { type, id: String(slot) };
  }
  if (typeof raw.id !== 'string' || !isValidId(raw.id)) {
    throw new HttpError(400, 'Choose a valid linked item, shelf, or game.');
  }
  return { type, id: raw.id };
}

export async function reminderLinkExists(link) {
  if (!link) return true;
  if (link.type === 'shelf') return Number(link.id) >= 0 && Number(link.id) < SHELF_SLOTS;
  if (link.type === 'item') {
    const store = await readStore();
    return store.items.some((item) => item.id === link.id);
  }
  if (link.type === 'project') {
    const hub = await readHubStore();
    return hub.projects.some((project) => project.id === link.id);
  }
  const launcher = await readLauncherStore();
  return launcher.entries.some((entry) => entry.id === link.id);
}

export function reminderDurationFor(source, existing, kind, due) {
  if (kind !== 'timer') return 0;
  const raw = Number(source.durationSeconds ?? existing?.durationSeconds);
  if (Number.isFinite(raw) && raw >= 1) return Math.min(86400, Math.max(1, Math.round(raw)));
  const createdMs = new Date(existing?.createdAt || Date.now()).getTime();
  const derived = Number.isFinite(createdMs) ? Math.round((due.getTime() - createdMs) / 1000) : 0;
  return Math.min(86400, Math.max(1, derived || 1));
}

export function normalizeReminder(input, existing = null) {
  const source = input && typeof input === 'object' && !Array.isArray(input) ? input : {};
  const now = new Date().toISOString();
  const kind = REMINDER_KINDS.has(source.kind) ? source.kind : existing?.kind || 'reminder';
  const title = cleanLine(source.title ?? existing?.title ?? (kind === 'timer' ? 'Timer' : 'Reminder'), 120);
  if (!title) throw new HttpError(400, 'Give this reminder a name.');
  const dueValue = source.dueAt ?? existing?.dueAt;
  const due = new Date(dueValue);
  if (typeof dueValue !== 'string' || Number.isNaN(due.getTime())) {
    throw new HttpError(400, 'Choose a valid date and time.');
  }
  const status = REMINDER_STATUSES.has(source.status) ? source.status : existing?.status || 'upcoming';
  const link = source.link === undefined ? existing?.link || null : parseReminderLink(source.link);
  const rawRecurrence = source.recurrence ?? existing?.recurrence ?? 'none';
  const recurrence = kind === 'timer' ? 'none' : REMINDER_RECURRENCES.has(rawRecurrence) ? rawRecurrence : 'none';
  const existingId = existing?.id;
  return {
    id: typeof existingId === 'string' && isValidId(existingId) ? existingId : makeId('rem'),
    kind,
    title,
    description: cleanText(source.description ?? existing?.description ?? '', 600),
    dueAt: due.toISOString(),
    recurrence,
    durationSeconds: reminderDurationFor(source, existing, kind, due),
    link,
    status,
    createdAt: existing?.createdAt || validIsoDate(source.createdAt, now),
    updatedAt: typeof source.updatedAt === 'string' ? validIsoDate(source.updatedAt, existing?.updatedAt || now) : existing?.updatedAt || now,
    completedAt: typeof source.completedAt === 'string' ? source.completedAt : existing?.completedAt || '',
    dismissedAt: typeof source.dismissedAt === 'string' ? source.dismissedAt : existing?.dismissedAt || '',
    notifiedForDueAt: typeof source.notifiedForDueAt === 'string' ? source.notifiedForDueAt : existing?.notifiedForDueAt || '',
    missedAt:
      typeof (source.missedAt ?? existing?.missedAt) === 'string'
        ? validIsoDate(source.missedAt ?? existing?.missedAt, '')
        : '',
  };
}

/** Mark reminders that became due while Beast was closed (once per server launch). */
export async function markMissedRemindersAtLaunch() {
  const stamp = new Date(SERVER_STARTED_AT_MS).toISOString();
  let changed = false;
  await mutateReminders((store) => {
    for (const reminder of store.reminders) {
      if (reminder.status !== 'upcoming') continue;
      if (reminder.missedAt) continue;
      const dueMs = new Date(reminder.dueAt).getTime();
      if (!Number.isFinite(dueMs) || dueMs > SERVER_STARTED_AT_MS) continue;
      if (reminder.notifiedForDueAt === reminder.dueAt) continue;
      reminder.missedAt = stamp;
      reminder.updatedAt = stamp;
      changed = true;
    }
  });
  return changed;
}

export async function readRemindersStore() {
  let raw;
  try {
    raw = await readFile(REMINDERS_FILE, 'utf8');
  } catch {
    return { version: 1, reminders: [] };
  }
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { version: 1, reminders: [] };
  }
  const reminders = [];
  for (const item of Array.isArray(parsed?.reminders) ? parsed.reminders : []) {
    try {
      reminders.push(normalizeReminder(item, item));
    } catch {
      /* Skip a damaged reminder instead of losing the rest. */
    }
  }
  return { version: 1, reminders };
}

export async function writeRemindersStore(store) {
  const temp = `${REMINDERS_FILE}.${randomBytes(4).toString('hex')}.tmp`;
  await writeFile(temp, `${JSON.stringify({ version: 1, reminders: store.reminders }, null, 2)}\n`, 'utf8');
  await rename(temp, REMINDERS_FILE);
}

const NO_REMINDER_WRITE = Symbol('no-reminder-write');

export function mutateReminders(mutator) {
  const run = remindersQueue.then(async () => {
    const store = await readRemindersStore();
    const result = await mutator(store);
    if (result !== NO_REMINDER_WRITE) await writeRemindersStore(store);
    return result;
  });
  remindersQueue = run.catch(() => {});
  return run;
}

export async function clearReminderLinks(match) {
  let cleared = 0;
  const result = await mutateReminders((store) => {
    const stamp = new Date().toISOString();
    for (const reminder of store.reminders) {
      if (reminder.link && match(reminder.link)) {
        reminder.link = null;
        reminder.updatedAt = stamp;
        cleared += 1;
      }
    }
    return cleared > 0 ? cleared : NO_REMINDER_WRITE;
  });
  return result === NO_REMINDER_WRITE ? 0 : result;
}

export function sortedReminders(reminders) {
  const upcoming = reminders
    .filter((reminder) => reminder.status === 'upcoming')
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
  const finished = reminders
    .filter((reminder) => reminder.status !== 'upcoming')
    .sort((a, b) => new Date(b.updatedAt) - new Date(a.updatedAt));
  return [...upcoming, ...finished];
}
