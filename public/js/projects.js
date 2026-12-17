/* Project spaces: gather existing captures, collections, games/apps, files, reminders, and next steps. */

import {
  state,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  showToast,
  isDesktop,
  invokeTauri,
  api,
  COLOR_PRESETS,
} from './core.js';
import { esc, icon, localImageSrc } from './utils.js';
import { coverCropClass, coverCropStyle } from './covers.js';
import { openCoverAdjuster } from './cover-adjust.js';
import { prepareImageFile } from './capture-fields.js';
import {
  ensureHub,
  projectById,
  workflowById,
  projectItems,
  projectCollections,
  projectLauncherEntries,
  projectReminders,
  createProject,
  updateProject,
  deleteProject,
  formatShortDate,
  formatRelative,
} from './hub.js';
import { ensureLauncher, launchEntry } from './launcher.js';
import { refreshReminders } from './reminders.js';

let loadingPromise = null;
let mountController = null;

function rerender() {
  window.dispatchEvent(new CustomEvent('beast:re-render'));
}

function goProjects(focusId = null) {
  state.hubFocusProjectId = focusId;
  if (location.hash === '#/projects') rerender();
  else location.hash = '#/projects';
  window.scrollTo(0, 0);
}

function triggerLoad() {
  if (loadingPromise) return;
  loadingPromise = Promise.all([
    ensureHub(),
    ensureLauncher(),
    refreshReminders({ silent: true }),
  ])
    .catch(() => {})
    .then(() => {
      loadingPromise = null;
      rerender();
    });
}

function basename(filePath) {
  const parts = String(filePath || '').split(/[\\/]/).filter(Boolean);
  return parts[parts.length - 1] || String(filePath || '');
}

function projectKindLabel(project) {
  return project.kind === 'game' ? 'Game workspace' : 'Project space';
}

function safeColor(value) {
  return typeof value === 'string' && /^#[0-9a-fA-F]{6}$/.test(value) ? value : '#7fa392';
}

function projectCardMarkup(project) {
  const items = projectItems(project).length;
  const collections = projectCollections(project).length;
  const apps = projectLauncherEntries(project).length;
  const steps = (project.nextSteps || []).filter((step) => !step.done).length;
  const reminders = projectReminders(project.id).filter((reminder) => reminder.status === 'upcoming').length;
  const coverSrc = localImageSrc(project.cover);
  return `<article class="project-card${coverSrc ? ' has-cover' : ''}" style="--project-color:${safeColor(project.color)}">
    <button type="button" class="project-card-main" data-project-open="${esc(project.id)}">
      ${coverSrc ? `<span class="project-cover"><img class="project-cover-img${coverCropClass(project.coverCrop)}" src="${esc(coverSrc)}"${coverCropStyle(project.coverCrop)} alt="" loading="lazy" decoding="async"></span>` : ''}
      <span class="project-card-top"><span class="project-kind">${esc(projectKindLabel(project))}</span>${project.workflowId ? `<span class="project-chip">${icon('play', 12)} Workflow</span>` : ''}</span>
      <h2>${esc(project.name)}</h2>
      <p class="project-card-desc">${esc(project.description || 'No description yet. Add notes, captures, apps, and next steps as the project grows.')}</p>
      <span class="project-stats">
        <span>${items} ${items === 1 ? 'item' : 'items'}</span>
        <span>${collections} ${collections === 1 ? 'collection' : 'collections'}</span>
        <span>${apps} ${apps === 1 ? 'app' : 'apps'}</span>
        <span>${steps} ${steps === 1 ? 'next step' : 'next steps'}</span>
        ${reminders ? `<span>${reminders} ${reminders === 1 ? 'reminder' : 'reminders'}</span>` : ''}
      </span>
    </button>
    <div class="project-card-actions">
      <button type="button" class="btn btn-quiet btn-small" data-project-edit="${esc(project.id)}">${icon('pencil', 14)} Edit</button>
      <button type="button" class="btn btn-quiet btn-small launcher-remove" data-project-delete="${esc(project.id)}" aria-label="Delete ${esc(project.name)}">${icon('trash', 14)}</button>
    </div>
  </article>`;
}

function detailItemMarkup(item, project) {
  const type = item.type === 'link' ? 'Link' : item.type === 'thought' ? 'Thought' : 'Image';
  return `<li class="project-linked-row">
    <button type="button" class="project-linked-main" data-item-id="${esc(item.id)}">
      <span class="project-linked-icon">${icon(item.type === 'link' ? 'link' : item.type === 'thought' ? 'thought' : 'image', 14)}</span>
      <span><strong>${esc(item.title || item.url || 'Untitled capture')}</strong><small>${esc(type)}${item.tags?.length ? ` · ${esc(item.tags.slice(0, 3).join(', '))}` : ''}</small></span>
    </button>
    <button type="button" class="icon-btn" data-project-unlink-item="${esc(item.id)}" aria-label="Unlink this capture">${icon('close', 14)}</button>
  </li>`;
}

function projectDetailMarkup(project) {
  const items = projectItems(project);
  const linkedIds = new Set(items.map((item) => item.id));
  const linkableItems = [...(state.library.items || [])].filter((item) => !linkedIds.has(item.id));
  const collections = projectCollections(project);
  const linkedCollectionIds = new Set(collections.map((collection) => collection.id));
  const linkableCollections = (state.library.collections || []).filter((collection) => !linkedCollectionIds.has(collection.id));
  const linkedApps = projectLauncherEntries(project).filter((entry) => entry.id !== project.gameId);
  const linkedAppIds = new Set([...linkedApps.map((entry) => entry.id), project.gameId].filter(Boolean));
  const linkableApps = [...(state.launcher.entries || [])].filter((entry) => !linkedAppIds.has(entry.id));
  const game = project.gameId ? state.launcher.entries.find((entry) => entry.id === project.gameId) : null;
  const reminders = projectReminders(project.id);
  const upcomingReminders = reminders.filter((reminder) => reminder.status === 'upcoming');
  const workflows = state.hub.workflows || [];
  const linkedWorkflow = project.workflowId ? workflowById(project.workflowId) : null;
  const locations = project.locations || [];
  const steps = project.nextSteps || [];
  const openSteps = steps.filter((step) => !step.done).length;
  const completedSteps = steps.length - openSteps;
  const activity = project.activity || [];

  return `<section class="scene projects-scene project-detail" style="--project-color:${safeColor(project.color)}">
    <header class="scene-head project-detail-head">
      <button type="button" class="btn btn-quiet btn-small" data-project-back>${icon('arrowLeft', 14)} All projects</button>
      <span class="scene-rule" aria-hidden="true"></span>
      <div class="launcher-head-actions">
        <button type="button" class="btn btn-outline btn-small" data-project-edit="${esc(project.id)}">${icon('pencil', 14)} Edit project</button>
        <button type="button" class="btn btn-quiet btn-small launcher-remove" data-project-delete="${esc(project.id)}" aria-label="Delete ${esc(project.name)}">${icon('trash', 14)}</button>
      </div>
    </header>
    ${project.cover ? `<div class="project-detail-cover"><img class="project-cover-img${coverCropClass(project.coverCrop)}" src="${esc(localImageSrc(project.cover))}"${coverCropStyle(project.coverCrop)} alt="" decoding="async"></div>` : ''}
    <div class="project-hero">
      <span class="project-color-dot" aria-hidden="true"></span>
      <div>
        <p class="eyebrow">${esc(projectKindLabel(project))}</p>
        <h1 class="project-title">${esc(project.name)}</h1>
        <p class="project-desc">${esc(project.description || 'No description yet.')}</p>
        <p class="project-hero-meta">Updated ${esc(formatRelative(project.updatedAt) || 'just now')} · This space links existing items; it does not copy or duplicate them.</p>
      </div>
    </div>

    <div class="project-detail-grid">
      <section class="project-panel">
        <div class="project-panel-head"><h2>${icon('layers', 16)} Captures &amp; collections</h2><span class="fine">${items.length + collections.length} linked</span></div>
        ${collections.length
          ? `<ul class="project-linked-list">${collections
              .map(
                (collection) => `<li class="project-linked-row"><button type="button" class="project-linked-main" data-browse-collection="${esc(collection.id)}"><span class="project-linked-icon">${icon('collections', 14)}</span><span><strong>${esc(collection.name)}</strong><small>Collection · opens in Library</small></span></button><button type="button" class="icon-btn" data-project-unlink-collection="${esc(collection.id)}" aria-label="Unlink collection">${icon('close', 14)}</button></li>`
              )
              .join('')}</ul>`
          : ''}
        ${items.length
          ? `<ul class="project-linked-list">${items.map((item) => detailItemMarkup(item, project)).join('')}</ul>`
          : `<p class="field-help">No saved captures or thoughts linked yet. Pick one below.</p>`}
        <div class="project-link-row">
          <label class="field"><span class="sr-only">Link a saved capture</span><select id="project-item-select" ${linkableItems.length ? '' : 'disabled'}>${linkableItems.length ? `<option value="">Choose a saved capture…</option>${linkableItems.map((item) => `<option value="${esc(item.id)}">${esc(item.title || item.url || 'Untitled capture')}</option>`).join('')}` : '<option value="">Every saved capture is linked</option>'}</select></label>
          <button type="button" class="btn btn-outline btn-small" data-project-add-item ${linkableItems.length ? '' : 'disabled'}>${icon('plus', 14)} Link capture</button>
        </div>
        <div class="project-link-row">
          <label class="field"><span class="sr-only">Link a collection</span><select id="project-collection-select" ${linkableCollections.length ? '' : 'disabled'}>${linkableCollections.length ? `<option value="">Choose a collection…</option>${linkableCollections.map((collection) => `<option value="${esc(collection.id)}">${esc(collection.name)}</option>`).join('')}` : '<option value="">Every collection is linked</option>'}</select></label>
          <button type="button" class="btn btn-outline btn-small" data-project-add-collection ${linkableCollections.length ? '' : 'disabled'}>${icon('plus', 14)} Link collection</button>
        </div>
      </section>

      <section class="project-panel">
        <div class="project-panel-head"><h2>${icon('gamepad', 16)} Games, apps &amp; launchers</h2><span class="fine">${linkedApps.length + (game ? 1 : 0)} linked</span></div>
        ${game
          ? `<div class="project-game-row"><span class="project-linked-icon">${icon('gamepad', 16)}</span><div><strong>${esc(game.name)}</strong><small>Game workspace${game.targetMissing ? ' · shortcut missing' : ''}</small></div><button type="button" class="btn btn-accent btn-small" data-launcher-launch="${esc(game.id)}">${icon('play', 14)} Launch</button></div>`
          : project.kind === 'game'
            ? `<p class="field-help">The linked game was removed from Games &amp; Apps. Edit the project to pick another game.</p>`
            : ''}
        ${linkedApps.length
          ? `<ul class="project-linked-list">${linkedApps
              .map(
                (entry) => `<li class="project-linked-row"><button type="button" class="project-linked-main" data-launcher-launch="${esc(entry.id)}"><span class="project-linked-icon">${icon('play', 14)}</span><span><strong>${esc(entry.name)}</strong><small>${esc(entry.category || 'App')} · click to launch</small></span></button><button type="button" class="icon-btn" data-project-unlink-launcher="${esc(entry.id)}" aria-label="Unlink ${esc(entry.name)}">${icon('close', 14)}</button></li>`
              )
              .join('')}</ul>`
          : `<p class="field-help">Add related apps, mod managers, or launch shortcuts here.</p>`}
        <div class="project-link-row">
          <label class="field"><span class="sr-only">Link a game or app</span><select id="project-launcher-select" ${linkableApps.length ? '' : 'disabled'}>${linkableApps.length ? `<option value="">Choose a game or app…</option>${linkableApps.map((entry) => `<option value="${esc(entry.id)}">${esc(entry.name)} (${esc(entry.category || 'App')})</option>`).join('')}` : '<option value="">Every game and app is linked</option>'}</select></label>
          <button type="button" class="btn btn-outline btn-small" data-project-add-launcher ${linkableApps.length ? '' : 'disabled'}>${icon('plus', 14)} Link app</button>
        </div>
      </section>

      <section class="project-panel">
        <div class="project-panel-head"><h2>${icon('folder', 16)} Files &amp; folders</h2><span class="fine">${locations.length} linked</span></div>
        ${locations.length
          ? `<ul class="project-linked-list">${locations
              .map(
                (location) => `<li class="project-linked-row"><span class="project-linked-icon">${icon(location.type === 'folder' ? 'folder' : 'library', 14)}</span><span class="project-location-copy"><strong>${esc(location.name)}</strong><small title="${esc(location.path)}">${esc(location.path)}</small></span><button type="button" class="icon-btn" data-project-remove-location="${esc(location.id)}" aria-label="Remove ${esc(location.name)}">${icon('close', 14)}</button></li>`
              )
              .join('')}</ul>`
          : `<p class="field-help">Link project folders or working files. beast stores the path only; it does not move or copy them.</p>`}
        <div class="project-link-actions">
          <button type="button" class="btn btn-outline btn-small" data-project-add-folder>${icon('folder', 14)} Add folder</button>
          <button type="button" class="btn btn-outline btn-small" data-project-add-file>${icon('plus', 14)} Add file</button>
        </div>
        ${isDesktop() ? '' : '<p class="field-help">Picking new folders and files works in the beast desktop app.</p>'}
      </section>

      <section class="project-panel">
        <div class="project-panel-head"><h2>${icon('check', 16)} Next steps</h2><span class="fine">${openSteps} open${completedSteps ? ` · ${completedSteps} done` : ''}</span></div>
        ${steps.length
          ? `<ul class="project-steps">${steps
              .map(
                (step) => `<li class="project-step${step.done ? ' is-done' : ''}"><label><input type="checkbox" data-project-step-toggle="${esc(step.id)}" ${step.done ? 'checked' : ''} /><span>${esc(step.text)}</span></label><button type="button" class="icon-btn" data-project-step-remove="${esc(step.id)}" aria-label="Remove step">${icon('close', 14)}</button></li>`
              )
              .join('')}</ul>`
          : `<p class="field-help">No next steps yet. Add one small thing to move this project forward.</p>`}
        <form class="project-link-row" id="project-step-form">
          <label class="field"><span class="sr-only">Add a next step</span><input id="project-step-input" type="text" maxlength="200" placeholder="Add a small next step…" autocomplete="off" /></label>
          <button type="submit" class="btn btn-accent btn-small">${icon('plus', 14)} Add step</button>
        </form>
      </section>

      <section class="project-panel">
        <div class="project-panel-head"><h2>${icon('bell', 16)} Reminders</h2><span class="fine">${upcomingReminders.length ? `${upcomingReminders.length} upcoming` : 'None upcoming'}</span></div>
        ${reminders.length
          ? `<ul class="project-linked-list">${reminders
              .map(
                (reminder) => `<li class="project-linked-row"><span class="project-linked-icon">${icon(reminder.kind === 'timer' ? 'timer' : 'bell', 14)}</span><span class="project-location-copy"><strong>${esc(reminder.title)}</strong><small>${esc(new Date(reminder.dueAt).toLocaleString('en-GB', { day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit' }))} · ${esc(reminder.status === 'upcoming' ? 'Upcoming' : reminder.status === 'completed' ? 'Done' : 'Dismissed')}</small></span></li>`
              )
              .join('')}</ul>`
          : `<p class="field-help">Link a reminder to this project so it shows here.</p>`}
        <div class="project-link-actions"><button type="button" class="btn btn-outline btn-small" data-project-new-reminder>${icon('plus', 14)} Set a reminder for this project</button></div>
      </section>

      <section class="project-panel">
        <div class="project-panel-head"><h2>${icon('play', 16)} Workflow</h2><span class="fine">${linkedWorkflow ? esc(linkedWorkflow.name) : 'Not linked'}</span></div>
        <p class="field-help">Attach a workflow to open this project's apps, folders, and links together.</p>
        <label class="field"><span class="sr-only">Workflow for this project</span><select id="project-workflow-select"><option value="">No workflow linked</option>${workflows.map((workflow) => `<option value="${esc(workflow.id)}"${workflow.id === project.workflowId ? ' selected' : ''}>${esc(workflow.name)}${workflow.enabled === false ? ' (disabled)' : ''}</option>`).join('')}</select></label>
        <div class="project-link-actions">${linkedWorkflow ? `<button type="button" class="btn btn-outline btn-small" data-workflow-preview="${esc(linkedWorkflow.id)}" ${linkedWorkflow.enabled === false ? 'disabled' : ''}>${icon('play', 14)} Preview &amp; run</button>` : ''}<button type="button" class="btn btn-quiet btn-small" data-project-open-workflows>Open Workflows</button></div>
      </section>
    </div>

    <section class="project-panel project-activity">
      <div class="project-panel-head"><h2>${icon('clock', 16)} Recent activity</h2><span class="fine">Stored locally</span></div>
      <ul class="project-activity-list">${activity.length ? activity.slice(0, 8).map((entry) => `<li><span>${esc(entry.text)}</span><time datetime="${esc(entry.at)}">${esc(formatRelative(entry.at) || formatShortDate(entry.at))}</time></li>`).join('') : '<li><span>Workspace created</span><time>Just now</time></li>'}</ul>
    </section>
  </section>`;
}

export function projectsMarkup() {
  if (!state.hub.loaded) {
    triggerLoad();
    return `<section class="scene projects-scene">
      <header class="scene-head"><h1 class="scene-label"><span class="scene-word">Projects</span></h1></header>
      <p class="launcher-loading">Loading project spaces…</p>
    </section>`;
  }
  if (state.hub.error) {
    return `<section class="scene projects-scene">
      <header class="scene-head"><h1 class="scene-label"><span class="scene-word">Projects</span></h1></header>
      <p class="form-error" role="alert">${esc(state.hub.error)} <button type="button" class="link-btn" data-project-retry>Try again</button></p>
    </section>`;
  }
  if (!loadingPromise && (!state.launcher.loaded || !state.reminders.loaded)) triggerLoad();
  const focused = state.hubFocusProjectId ? projectById(state.hubFocusProjectId) : null;
  if (state.hubFocusProjectId && !focused) state.hubFocusProjectId = null;
  if (focused) return projectDetailMarkup(focused);
  const projects = state.hub.projects || [];
  return `<section class="scene projects-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Projects</span><span class="scene-count">${projects.length ? `${projects.length} ${projects.length === 1 ? 'space' : 'spaces'}` : 'Optional project spaces'}</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
      <div class="launcher-head-actions">
        <button type="button" class="btn btn-accent btn-small" data-project-new>${icon('plus', 15)} New project</button>
      </div>
    </header>
    <p class="launcher-lede">Gather existing captures, collections, games, apps, folders, reminders, and next steps for a website, app, game mod, or personal project. Project spaces link to things you already saved; they do not duplicate them.</p>
    ${projects.length
      ? `<div class="project-grid">${projects.map(projectCardMarkup).join('')}</div>`
      : `<div class="launcher-empty">
          <span class="launcher-empty-icon" aria-hidden="true">${icon('folder', 38)}</span>
          <h2>Start with one small project.</h2>
          <p>Give it a name, then link existing captures, apps, folders, and next steps. You can also open a game's workspace from Games &amp; Apps.</p>
          <div class="launcher-empty-actions"><button type="button" class="btn btn-accent" data-project-new>${icon('plus', 15)} Create your first project</button></div>
        </div>`}
  </section>`;
}

export function openProjectEditor(project = null, trigger = null, preset = {}) {
  const colors = [...new Set([...(COLOR_PRESETS || []), '#7fa392', '#c98f6f', '#86a4b8'])];
  const draft = {
    name: preset.name ?? project?.name ?? '',
    description: project?.description ?? '',
    color: project?.color ?? preset.color ?? '#7fa392',
    kind: preset.kind ?? project?.kind ?? 'project',
    gameId: preset.gameId ?? project?.gameId ?? '',
    cover: project?.cover || '',
    coverCrop: project?.coverCrop || null,
  };
  const gameEntries = [...(state.launcher.entries || [])].sort((a, b) => a.name.localeCompare(b.name));
  const html = `<section class="modal sheet-modal project-editor-modal" role="dialog" aria-modal="true" aria-labelledby="project-editor-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Projects <span class="eyebrow-slash">/</span> ${project ? 'Edit project' : 'New project'}</p>
        <h2 class="sheet-title" id="project-editor-title">${project ? `Edit ${esc(project.name)}` : draft.kind === 'game' ? 'New game workspace' : 'New project space'}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close project editor">${icon('close', 18)}</button>
    </header>
    <form class="sheet-body project-editor-body" id="project-form" novalidate>
      <label class="field"><span class="field-label">Project name</span><input id="project-name" type="text" maxlength="80" value="${esc(draft.name)}" placeholder="e.g. Portfolio website" autocomplete="off" /></label>
      <label class="field"><span class="field-label">Description <span class="opt">Optional</span></span><textarea id="project-description" rows="3" maxlength="2000" placeholder="What is this project about?">${esc(draft.description)}</textarea></label>
      <div class="collection-cover-field">
        <span class="field-label">Cover image <span class="opt">Optional</span></span>
        <div class="collection-cover-preview project-cover-preview" id="project-cover-preview"></div>
        <div class="launcher-media-actions">
          <label class="btn btn-outline btn-small launcher-file-btn">${icon('upload', 14)} <span class="launcher-file-label">${draft.cover ? 'Replace cover' : 'Choose cover'}</span><input id="project-cover-file" type="file" accept="image/png,image/jpeg,image/webp,image/gif,image/avif" /></label>
          <button type="button" class="btn btn-quiet btn-small" id="project-cover-adjust" hidden>Adjust cover</button>
          <button type="button" class="btn btn-quiet btn-small" id="project-cover-remove" hidden>Remove</button>
        </div>
        <p class="field-help">Shown at the top of the project card and project page. The original image is kept.</p>
      </div>
      <div class="project-editor-grid">
        <label class="field"><span class="field-label">Kind</span><select id="project-kind"><option value="project"${draft.kind === 'project' ? ' selected' : ''}>Project space</option><option value="game"${draft.kind === 'game' ? ' selected' : ''}>Game workspace</option></select></label>
        <label class="field"><span class="field-label">Accent colour</span><input id="project-color" type="color" value="${esc(safeColor(draft.color))}" /></label>
      </div>
      <div id="project-game-field"${draft.kind === 'game' ? '' : ' hidden'}><label class="field"><span class="field-label">Linked game <span class="opt">Optional</span></span><select id="project-game"><option value="">No game linked</option>${gameEntries.map((entry) => `<option value="${esc(entry.id)}"${entry.id === draft.gameId ? ' selected' : ''}>${esc(entry.name)} (${esc(entry.category || 'App')})</option>`).join('')}</select></label></div>
      <p class="field-help">Project spaces are optional and local. You can change or delete this space without deleting the items, games, or folders it links to.</p>
      <p class="form-error" id="project-form-error" role="alert" hidden></p>
      <footer class="capture-foot">
        <p class="foot-note">Stored in hub.json on this device.</p>
        <div class="foot-actions">
          <button type="button" class="btn btn-outline" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent" id="project-save">${project ? 'Save project' : 'Create project'}</button>
        </div>
      </footer>
    </form>
  </section>`;

  openBaseModal({
    kind: 'project-editor',
    html,
    trigger,
    initialFocus: '#project-name',
    onReady: (layer, signal, modal) => {
      const form = layer.querySelector('#project-form');
      const kindSelect = layer.querySelector('#project-kind');
      const gameField = layer.querySelector('#project-game-field');
      const errorElement = layer.querySelector('#project-form-error');
      const saveButton = layer.querySelector('#project-save');
      const coverPreview = layer.querySelector('#project-cover-preview');
      const coverFile = layer.querySelector('#project-cover-file');
      const coverAdjust = layer.querySelector('#project-cover-adjust');
      const coverRemove = layer.querySelector('#project-cover-remove');
      let busy = false;
      const renderCover = () => {
        coverPreview.innerHTML = draft.cover
          ? `<img class="${draft.coverCrop ? 'is-cropped' : ''}" src="${esc(localImageSrc(draft.cover))}"${coverCropStyle(draft.coverCrop)} alt="Project cover preview">`
          : `<span class="collection-cover-empty">${icon('image', 22)}<small>No cover yet</small></span>`;
        coverPreview.classList.toggle('has-cover', Boolean(draft.cover));
        coverAdjust.hidden = !draft.cover;
        coverRemove.hidden = !draft.cover;
      };
      renderCover();
      coverFile.addEventListener(
        'change',
        async () => {
          const file = coverFile.files?.[0];
          coverFile.value = '';
          if (!file) return;
          if (!/^image\//.test(file.type || '')) {
            errorElement.textContent = 'Choose an image file (PNG, JPG, WebP, GIF, or AVIF).';
            errorElement.hidden = false;
            return;
          }
          errorElement.hidden = true;
          try {
            const prepared = await prepareImageFile(file);
            const uploaded = await api('/api/upload', {
              method: 'POST',
              body: prepared,
              headers: { 'Content-Type': prepared.type || 'image/jpeg' },
            });
            if (!uploaded?.image) throw new Error('The image could not be uploaded.');
            draft.cover = uploaded.image;
            draft.coverCrop = null;
            renderCover();
          } catch (error) {
            errorElement.textContent = error?.message || 'That image could not be used.';
            errorElement.hidden = false;
          }
        },
        { signal }
      );
      coverAdjust.addEventListener(
        'click',
        () => {
          if (!draft.cover) return;
          openCoverAdjuster({
            src: localImageSrc(draft.cover),
            crop: draft.coverCrop,
            aspect: 16 / 7,
            title: layer.querySelector('#project-name')?.value.trim() || 'Project',
            destination: 'project cards and pages',
            onSave: (crop) => {
              draft.coverCrop = crop;
              renderCover();
            },
          });
        },
        { signal }
      );
      coverRemove.addEventListener(
        'click',
        () => {
          draft.cover = '';
          draft.coverCrop = null;
          renderCover();
        },
        { signal }
      );
      kindSelect.addEventListener('change', () => {
        gameField.hidden = kindSelect.value !== 'game';
      }, { signal });
      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        const name = layer.querySelector('#project-name')?.value.trim() || '';
        if (!name) {
          errorElement.textContent = 'Give this project a name.';
          errorElement.hidden = false;
          layer.querySelector('#project-name')?.focus();
          return;
        }
        errorElement.hidden = true;
        const payload = {
          name,
          description: layer.querySelector('#project-description')?.value.trim() || '',
          color: layer.querySelector('#project-color')?.value || '#7fa392',
          kind: kindSelect.value === 'game' ? 'game' : 'project',
          gameId: kindSelect.value === 'game' ? layer.querySelector('#project-game')?.value || '' : '',
          cover: draft.cover || null,
          coverCrop: draft.cover ? draft.coverCrop : null,
        };
        busy = true;
        modal.busy = true;
        saveButton.disabled = true;
        const original = saveButton.textContent;
        saveButton.textContent = 'Saving…';
        try {
          let saved;
          if (project?.id) saved = await updateProject(project.id, payload);
          else saved = await createProject(payload);
          closeBaseModal({ restoreFocus: false, force: true });
          state.hubFocusProjectId = saved?.id || project?.id || null;
          if (location.hash === '#/projects') rerender();
          else location.hash = '#/projects';
          showToast(project ? `Project “${payload.name}” saved.` : `Project space “${payload.name}” created.`);
        } catch (error) {
          busy = false;
          modal.busy = false;
          saveButton.disabled = false;
          saveButton.textContent = original;
          errorElement.textContent = error?.message || 'Could not save this project. Try again.';
          errorElement.hidden = false;
        }
      }, { signal });
    },
  });
}

export function openGameWorkspace(entryId, trigger = null) {
  ensureHub()
    .then(() => {
      const entry = state.launcher.entries.find((item) => item.id === entryId);
      if (!entry) {
        showToast('That game or app is no longer in Games & Apps.', { duration: 5500 });
        return;
      }
      const existing = state.hub.projects.find((project) => project.gameId === entryId);
      if (existing) {
        goProjects(existing.id);
        return;
      }
      openProjectEditor(null, trigger, {
        kind: 'game',
        gameId: entryId,
        name: `${entry.name} workspace`,
        color: '#86a4b8',
      });
    })
    .catch((error) => showToast(error?.message || 'Could not open the workspace.', { duration: 5500 }));
}

async function addProjectLocation(project, type) {
  if (!isDesktop()) {
    showToast('Picking folders and files works in the beast desktop app.', { duration: 5500 });
    return;
  }
  try {
    const picked = await invokeTauri('pick_project_path', { kind: type === 'folder' ? 'folder' : 'file' });
    if (!picked) return;
    const locations = [...(project.locations || []), { name: basename(picked), path: picked, type }];
    await updateProject(project.id, { locations });
    rerender();
    showToast(type === 'folder' ? 'Folder linked to project.' : 'File linked to project.');
  } catch (error) {
    showToast(typeof error === 'string' ? error : error?.message || 'Could not add that item.', { duration: 5500 });
  }
}

export function handleProjectsClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  if (target.closest('[data-project-new]')) {
    openProjectEditor(null, target.closest('[data-project-new]'));
    return true;
  }
  if (target.closest('[data-project-retry]')) {
    state.hub.loaded = false;
    state.hub.error = '';
    triggerLoad();
    return true;
  }
  const open = target.closest('[data-project-open]');
  if (open) {
    goProjects(open.dataset.projectOpen);
    return true;
  }
  if (target.closest('[data-project-back]')) {
    goProjects(null);
    return true;
  }
  const edit = target.closest('[data-project-edit]');
  if (edit) {
    const project = projectById(edit.dataset.projectEdit);
    if (project) openProjectEditor(project, edit);
    return true;
  }
  const remove = target.closest('[data-project-delete]');
  if (remove) {
    const project = projectById(remove.dataset.projectDelete);
    if (!project) return true;
    openConfirm({
      eyebrow: 'Projects',
      title: `Delete “${project.name}”?`,
      bodyHtml: '<p>This removes the project space only. Linked captures, collections, games, apps, files, and reminders stay where they are.</p>',
      confirmLabel: 'Delete project',
      onConfirm: async () => {
        await deleteProject(project.id);
        state.hubFocusProjectId = null;
        rerender();
        showToast(`Project “${project.name}” deleted.`);
      },
    });
    return true;
  }
  const project = projectById(state.hubFocusProjectId);
  if (!project) return false;

  if (target.closest('[data-project-add-item]')) {
    const select = target.ownerDocument?.querySelector?.('#project-item-select') || document.querySelector('#project-item-select');
    const itemId = select?.value;
    if (!itemId) {
      showToast('Choose a saved capture first.', { duration: 4500 });
      return true;
    }
    updateProject(project.id, { itemIds: [...new Set([...(project.itemIds || []), itemId])] })
      .then(() => {
        rerender();
        showToast('Capture linked to project.');
      })
      .catch((error) => showToast(error?.message || 'Could not link that capture.', { duration: 5500 }));
    return true;
  }
  const unlinkItem = target.closest('[data-project-unlink-item]');
  if (unlinkItem) {
    const id = unlinkItem.dataset.projectUnlinkItem;
    updateProject(project.id, { itemIds: (project.itemIds || []).filter((itemId) => itemId !== id) })
      .then(() => {
        rerender();
        showToast('Capture unlinked. The capture itself is unchanged.');
      })
      .catch((error) => showToast(error?.message || 'Could not unlink that capture.', { duration: 5500 }));
    return true;
  }
  if (target.closest('[data-project-add-collection]')) {
    const collectionId = document.querySelector('#project-collection-select')?.value;
    if (!collectionId) {
      showToast('Choose a collection first.', { duration: 4500 });
      return true;
    }
    updateProject(project.id, { collectionIds: [...new Set([...(project.collectionIds || []), collectionId])] })
      .then(() => {
        rerender();
        showToast('Collection linked to project.');
      })
      .catch((error) => showToast(error?.message || 'Could not link that collection.', { duration: 5500 }));
    return true;
  }
  const unlinkCollection = target.closest('[data-project-unlink-collection]');
  if (unlinkCollection) {
    const id = unlinkCollection.dataset.projectUnlinkCollection;
    updateProject(project.id, { collectionIds: (project.collectionIds || []).filter((itemId) => itemId !== id) })
      .then(() => rerender())
      .catch((error) => showToast(error?.message || 'Could not unlink that collection.', { duration: 5500 }));
    return true;
  }
  if (target.closest('[data-project-add-launcher]')) {
    const launcherId = document.querySelector('#project-launcher-select')?.value;
    if (!launcherId) {
      showToast('Choose a game or app first.', { duration: 4500 });
      return true;
    }
    updateProject(project.id, { launcherIds: [...new Set([...(project.launcherIds || []), launcherId])] })
      .then(() => {
        rerender();
        showToast('Game or app linked to project.');
      })
      .catch((error) => showToast(error?.message || 'Could not link that app.', { duration: 5500 }));
    return true;
  }
  const unlinkLauncher = target.closest('[data-project-unlink-launcher]');
  if (unlinkLauncher) {
    const id = unlinkLauncher.dataset.projectUnlinkLauncher;
    updateProject(project.id, { launcherIds: (project.launcherIds || []).filter((itemId) => itemId !== id) })
      .then(() => rerender())
      .catch((error) => showToast(error?.message || 'Could not unlink that app.', { duration: 5500 }));
    return true;
  }
  if (target.closest('[data-project-add-folder]')) {
    addProjectLocation(project, 'folder');
    return true;
  }
  if (target.closest('[data-project-add-file]')) {
    addProjectLocation(project, 'file');
    return true;
  }
  const removeLocation = target.closest('[data-project-remove-location]');
  if (removeLocation) {
    const id = removeLocation.dataset.projectRemoveLocation;
    updateProject(project.id, { locations: (project.locations || []).filter((location) => location.id !== id) })
      .then(() => {
        rerender();
        showToast('Link removed. The file or folder itself is untouched.');
      })
      .catch((error) => showToast(error?.message || 'Could not remove that link.', { duration: 5500 }));
    return true;
  }
  const stepToggle = target.closest('[data-project-step-toggle]');
  if (stepToggle) {
    const id = stepToggle.dataset.projectStepToggle;
    const next = (project.nextSteps || []).map((step) => (step.id === id ? { ...step, done: !step.done } : step));
    updateProject(project.id, { nextSteps: next })
      .then(() => rerender())
      .catch((error) => showToast(error?.message || 'Could not update that step.', { duration: 5500 }));
    return true;
  }
  const stepRemove = target.closest('[data-project-step-remove]');
  if (stepRemove) {
    const id = stepRemove.dataset.projectStepRemove;
    updateProject(project.id, { nextSteps: (project.nextSteps || []).filter((step) => step.id !== id) })
      .then(() => rerender())
      .catch((error) => showToast(error?.message || 'Could not remove that step.', { duration: 5500 }));
    return true;
  }
  if (target.closest('[data-project-new-reminder]')) {
    state.pendingReminderLink = `project:${project.id}`;
    if (location.hash === '#/reminders') window.dispatchEvent(new HashChangeEvent('hashchange'));
    else location.hash = '#/reminders';
    return true;
  }
  if (target.closest('[data-project-open-workflows]')) {
    location.hash = '#/workflows';
    return true;
  }
  return false;
}

export function mountProjectsView() {
  mountController?.abort();
  mountController = new AbortController();
  const { signal } = mountController;
  if (state.route !== 'projects') return;
  const form = document.querySelector('#project-step-form');
  form?.addEventListener('submit', (event) => {
    event.preventDefault();
    const project = projectById(state.hubFocusProjectId);
    const input = form.querySelector('#project-step-input');
    const text = input?.value.trim() || '';
    if (!project) return;
    if (!text) {
      showToast('Write a next step first.', { duration: 4000 });
      return;
    }
    const nextSteps = [...(project.nextSteps || []), { text, done: false }];
    updateProject(project.id, { nextSteps })
      .then(() => {
        rerender();
        showToast('Next step added.');
      })
      .catch((error) => showToast(error?.message || 'Could not add that step.', { duration: 5500 }));
  }, { signal });
  document.querySelector('#project-workflow-select')?.addEventListener('change', (event) => {
    const project = projectById(state.hubFocusProjectId);
    if (!project) return;
    updateProject(project.id, { workflowId: event.target.value || '' })
      .then(() => {
        rerender();
        showToast(event.target.value ? 'Workflow linked to project.' : 'Workflow unlinked from project.');
      })
      .catch((error) => showToast(error?.message || 'Could not update the workflow link.', { duration: 5500 }));
  }, { signal });
}
