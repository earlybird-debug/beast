/* Shared project spaces, workflows, and device profile state. */

import { state, api } from './core.js';

export async function loadHub({ force = false } = {}) {
  if (state.hub.loaded && !force) return state.hub;
  try {
    const data = await api('/api/hub');
    state.hub = {
      projects: Array.isArray(data.projects) ? data.projects : [],
      workflows: Array.isArray(data.workflows) ? data.workflows : [],
      deviceProfiles: Array.isArray(data.deviceProfiles) ? data.deviceProfiles : [],
      loaded: true,
      error: '',
    };
  } catch (error) {
    state.hub = { ...state.hub, loaded: true, error: error?.message || 'Could not load projects and workflows.' };
  }
  return state.hub;
}

export async function ensureHub() {
  if (state.hub.loaded) return state.hub;
  return loadHub();
}

export function projectById(id) {
  return state.hub.projects.find((project) => project.id === id) || null;
}

export function workflowById(id) {
  return state.hub.workflows.find((workflow) => workflow.id === id) || null;
}

export function projectItems(project) {
  const ids = new Set(project?.itemIds || []);
  return state.library.items.filter((item) => ids.has(item.id));
}

export function projectCollections(project) {
  const ids = new Set(project?.collectionIds || []);
  return state.library.collections.filter((collection) => ids.has(collection.id));
}

export function projectLauncherEntries(project) {
  const ids = new Set(project?.launcherIds || []);
  if (project?.gameId) ids.add(project.gameId);
  return state.launcher.entries.filter((entry) => ids.has(entry.id));
}

export function projectReminders(projectId) {
  return (state.reminders.reminders || [])
    .filter((reminder) => reminder.link?.type === 'project' && reminder.link.id === projectId)
    .sort((a, b) => new Date(a.dueAt) - new Date(b.dueAt));
}

export function formatShortDate(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  return new Intl.DateTimeFormat('en-GB', { day: 'numeric', month: 'short', year: 'numeric' }).format(date);
}

export function formatRelative(value) {
  if (!value) return '';
  const date = new Date(value);
  if (Number.isNaN(date.getTime())) return '';
  const diff = Date.now() - date.getTime();
  if (diff < 60000) return 'Just now';
  if (diff < 3600000) return `${Math.floor(diff / 60000)} min ago`;
  if (diff < 86400000) return `${Math.floor(diff / 3600000)} h ago`;
  if (diff < 7 * 86400000) return `${Math.floor(diff / 86400000)} d ago`;
  return formatShortDate(date);
}

export async function createProject(payload) {
  const data = await api('/api/projects', { method: 'POST', body: payload });
  if (data?.project) state.hub.projects.unshift(data.project);
  return data.project;
}

export async function updateProject(id, payload) {
  const data = await api(`/api/projects/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
  if (data?.project) {
    const index = state.hub.projects.findIndex((project) => project.id === id);
    if (index >= 0) state.hub.projects[index] = data.project;
    else state.hub.projects.unshift(data.project);
  }
  return data.project;
}

export async function deleteProject(id) {
  await api(`/api/projects/${encodeURIComponent(id)}`, { method: 'DELETE' });
  state.hub.projects = state.hub.projects.filter((project) => project.id !== id);
  for (const reminder of state.reminders.reminders || []) {
    if (reminder.link?.type === 'project' && reminder.link.id === id) reminder.link = null;
  }
}

export async function createWorkflow(payload) {
  const data = await api('/api/workflows', { method: 'POST', body: payload });
  if (data?.workflow) state.hub.workflows.push(data.workflow);
  return data.workflow;
}

export async function updateWorkflow(id, payload) {
  const data = await api(`/api/workflows/${encodeURIComponent(id)}`, { method: 'PATCH', body: payload });
  if (data?.workflow) {
    const index = state.hub.workflows.findIndex((workflow) => workflow.id === id);
    if (index >= 0) state.hub.workflows[index] = data.workflow;
    else state.hub.workflows.push(data.workflow);
  }
  return data.workflow;
}

export async function deleteWorkflow(id) {
  await api(`/api/workflows/${encodeURIComponent(id)}`, { method: 'DELETE' });
  state.hub.workflows = state.hub.workflows.filter((workflow) => workflow.id !== id);
  for (const project of state.hub.projects) if (project.workflowId === id) project.workflowId = '';
}

export async function reorderWorkflows(order) {
  const data = await api('/api/workflows/reorder', { method: 'POST', body: { order } });
  if (Array.isArray(data?.workflows)) state.hub.workflows = data.workflows;
}

export async function createDeviceProfile(payload) {
  const data = await api('/api/device-profiles', { method: 'POST', body: payload });
  if (data?.profile) state.hub.deviceProfiles.unshift(data.profile);
  return data.profile;
}

export async function deleteDeviceProfile(id) {
  await api(`/api/device-profiles/${encodeURIComponent(id)}`, { method: 'DELETE' });
  state.hub.deviceProfiles = state.hub.deviceProfiles.filter((profile) => profile.id !== id);
}
