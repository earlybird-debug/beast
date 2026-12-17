/* Workflows: named routines made from safe launch actions (apps, folders, links). */

import {
  state,
  api,
  openBaseModal,
  closeBaseModal,
  openConfirm,
  showToast,
  isDesktop,
  invokeTauri,
} from './core.js';
import { esc, icon } from './utils.js';
import {
  ensureHub,
  createWorkflow,
  updateWorkflow,
  deleteWorkflow,
  reorderWorkflows,
  workflowById,
} from './hub.js';
import { ensureLauncher } from './launcher.js';

const ACTION_TYPES = [
  ['open_app', 'Open game or app'],
  ['open_folder', 'Open folder'],
  ['open_url', 'Open web link'],
];
const ACTION_LABELS = Object.fromEntries(ACTION_TYPES);

let loadingPromise = null;
let actionKey = 0;

function rerender() {
  window.dispatchEvent(new CustomEvent('beast:re-render'));
}

function triggerHubLoad() {
  if (state.hub.loaded || loadingPromise) return;
  loadingPromise = ensureHub()
    .then(() => {
      loadingPromise = null;
      rerender();
    })
    .catch(() => {
      loadingPromise = null;
    });
}

function actionTypeLabel(type) {
  return ACTION_LABELS[type] || 'Action';
}

function resolvedActionTarget(action) {
  if (action.type === 'open_app' && action.launcherId) {
    const entry = state.launcher.entries.find((item) => item.id === action.launcherId);
    return entry ? { target: entry.name, missing: entry.targetMissing } : { target: 'Removed game or app', missing: true };
  }
  return { target: action.target || 'No target set', missing: false };
}

export function workflowsMarkup() {
  if (!state.hub.loaded) {
    triggerHubLoad();
    return `<section class="scene workflows-scene">
      <header class="scene-head"><h1 class="scene-label"><span class="scene-word">Workflows</span></h1></header>
      <p class="launcher-loading">Loading workflows…</p>
    </section>`;
  }
  const workflows = state.hub.workflows || [];
  return `<section class="scene workflows-scene">
    <header class="scene-head">
      <h1 class="scene-label"><span class="scene-word">Workflows</span><span class="scene-count">${workflows.length ? `${workflows.length} ${workflows.length === 1 ? 'routine' : 'routines'}` : 'Safe launch routines'}</span></h1>
      <span class="scene-rule" aria-hidden="true"></span>
      <div class="launcher-head-actions">
        <button type="button" class="btn btn-accent btn-small" data-workflow-new>${icon('plus', 15)} New workflow</button>
      </div>
    </header>
    <p class="launcher-lede">A workflow opens a chosen set of games, apps, folders, and links together. You always see and can edit the list before it runs. Workflows cannot run shell commands or change hardware settings.</p>
    ${state.hub.error ? `<p class="form-error" role="alert">${esc(state.hub.error)} <button type="button" class="link-btn" data-workflow-retry>Try again</button></p>` : ''}
    ${
      workflows.length
        ? `<div class="workflow-list">${workflows
            .map((workflow, index) => {
              const actions = workflow.actions || [];
              const enabledActions = actions.filter((action) => action.enabled !== false);
              return `<article class="workflow-card${workflow.enabled === false ? ' is-disabled' : ''}" data-workflow-card="${esc(workflow.id)}">
                <div class="workflow-card-head">
                  <div>
                    <h2>${esc(workflow.name)}</h2>
                    <p class="workflow-meta">${actions.length} ${actions.length === 1 ? 'step' : 'steps'} · ${enabledActions.length} enabled${workflow.enabled === false ? ' · Workflow disabled' : ''}</p>
                  </div>
                  <button type="button" class="workflow-toggle${workflow.enabled === false ? '' : ' is-active'}" data-workflow-toggle="${esc(workflow.id)}" aria-pressed="${workflow.enabled !== false ? 'true' : 'false'}">${workflow.enabled === false ? 'Disabled' : 'Enabled'}</button>
                </div>
                ${workflow.description ? `<p class="workflow-desc">${esc(workflow.description)}</p>` : ''}
                <ol class="workflow-steps-summary">
                  ${actions
                    .map((action) => {
                      const resolved = resolvedActionTarget(action);
                      return `<li class="${action.enabled === false ? 'is-off' : ''}">${icon(action.type === 'open_url' ? 'link' : action.type === 'open_folder' ? 'folder' : 'play', 13)} <span>${esc(action.label || actionTypeLabel(action.type))}</span>${action.enabled === false ? ' <span class="workflow-off-tag">off</span>' : ''}</li>`;
                    })
                    .join('')}
                </ol>
                <div class="workflow-card-actions">
                  <button type="button" class="btn btn-accent btn-small" data-workflow-preview="${esc(workflow.id)}">${icon('play', 14)} Preview &amp; run</button>
                  <button type="button" class="btn btn-quiet btn-small" data-workflow-edit="${esc(workflow.id)}">${icon('pencil', 14)} Edit</button>
                  <span class="workflow-order-actions">
                    <button type="button" class="icon-btn" data-workflow-up="${esc(workflow.id)}" aria-label="Move ${esc(workflow.name)} up" ${index === 0 ? 'disabled' : ''}>↑</button>
                    <button type="button" class="icon-btn" data-workflow-down="${esc(workflow.id)}" aria-label="Move ${esc(workflow.name)} down" ${index === workflows.length - 1 ? 'disabled' : ''}>↓</button>
                  </span>
                  <button type="button" class="btn btn-quiet btn-small launcher-remove" data-workflow-delete="${esc(workflow.id)}" aria-label="Delete ${esc(workflow.name)}">${icon('trash', 14)}</button>
                </div>
              </article>`;
            })
            .join('')}</div>`
        : `<div class="launcher-empty">
            <span class="launcher-empty-icon" aria-hidden="true">${icon('play', 38)}</span>
            <h2>Build a routine you can repeat.</h2>
            <p>For example: open a project folder, launch your editor, and open its web link together. You check the list before every run.</p>
            <div class="launcher-empty-actions"><button type="button" class="btn btn-accent" data-workflow-new>${icon('plus', 15)} Create your first workflow</button></div>
          </div>`
    }
  </section>`;
}

function workflowDraft(workflow) {
  return {
    name: workflow?.name || '',
    description: workflow?.description || '',
    enabled: workflow?.enabled !== false,
    actions: (workflow?.actions || []).map((action) => ({
      _key: `a${++actionKey}`,
      type: action.type || 'open_url',
      label: action.label || '',
      target: action.target || '',
      launcherId: action.launcherId || '',
      enabled: action.enabled !== false,
    })),
  };
}

function launcherOptions(selected) {
  const entries = [...(state.launcher.entries || [])].sort((a, b) => a.name.localeCompare(b.name));
  return `<option value="">Custom executable, shortcut, or link…</option>${entries
    .map(
      (entry) =>
        `<option value="${esc(entry.id)}"${entry.id === selected ? ' selected' : ''}>${esc(entry.name)} (${esc(entry.category || 'App')})</option>`
    )
    .join('')}`;
}

function actionFieldsMarkup(action) {
  if (action.type === 'open_folder') {
    return `<label class="field"><span class="field-label">Folder path</span><div class="workflow-path-row"><input data-action-target type="text" maxlength="1024" value="${esc(action.target)}" placeholder="C:\\Users\\you\\Projects\\My site" autocomplete="off" spellcheck="false" /><button type="button" class="btn btn-outline btn-small" data-action-browse>Browse…</button></div></label>`;
  }
  if (action.type === 'open_url') {
    return `<label class="field"><span class="field-label">Web address</span><input data-action-target type="url" maxlength="2048" value="${esc(action.target)}" placeholder="https://example.com" autocomplete="off" spellcheck="false" /></label>`;
  }
  return `<label class="field"><span class="field-label">From Games &amp; Apps <span class="opt">Or use a custom path below</span></span><select data-action-launcher>${launcherOptions(action.launcherId)}</select></label>
    <label class="field"><span class="field-label">Executable, shortcut, or link <span class="opt">.exe, .lnk, .url, .appref-ms</span></span><input data-action-target type="text" maxlength="1024" value="${esc(action.target)}" placeholder="Used when no catalog entry is chosen" autocomplete="off" spellcheck="false" /></label>
    <p class="field-help">Workflows do not accept .bat or .cmd shell scripts, command arguments, or arbitrary commands.</p>`;
}

function actionsEditorMarkup(draft) {
  if (!draft.actions.length) {
    return `<p class="field-help">No actions yet. Add an app, folder, or web link.</p>`;
  }
  return draft.actions
    .map(
      (action, index) => `<div class="workflow-action-editor${action.enabled === false ? ' is-off' : ''}" data-action-index="${index}">
        <div class="workflow-action-row">
          <span class="workflow-step-no">${index + 1}</span>
          <label class="field workflow-type-field"><span class="sr-only">Action type</span><select data-action-type>${ACTION_TYPES.map(([value, label]) => `<option value="${value}"${value === action.type ? ' selected' : ''}>${label}</option>`).join('')}</select></label>
          <label class="workflow-inline-check"><input type="checkbox" data-action-enabled ${action.enabled !== false ? 'checked' : ''} /> Enabled</label>
          <span class="workflow-order-actions">
            <button type="button" class="icon-btn" data-action-up aria-label="Move step ${index + 1} up" ${index === 0 ? 'disabled' : ''}>↑</button>
            <button type="button" class="icon-btn" data-action-down aria-label="Move step ${index + 1} down" ${index === draft.actions.length - 1 ? 'disabled' : ''}>↓</button>
            <button type="button" class="icon-btn" data-action-remove aria-label="Remove step ${index + 1}">${icon('trash', 14)}</button>
          </span>
        </div>
        <div class="workflow-action-fields">
          ${actionFieldsMarkup(action)}
          <label class="field"><span class="field-label">Step label <span class="opt">Optional</span></span><input data-action-label type="text" maxlength="100" value="${esc(action.label)}" placeholder="Shown in the workflow preview" autocomplete="off" /></label>
        </div>
      </div>`
    )
    .join('');
}

export function openWorkflowEditor(workflow = null, trigger = null) {
  const draft = workflowDraft(workflow);
  const html = `<section class="modal sheet-modal workflow-editor-modal" role="dialog" aria-modal="true" aria-labelledby="workflow-editor-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Workflows <span class="eyebrow-slash">/</span> ${workflow ? 'Edit workflow' : 'New workflow'}</p>
        <h2 class="sheet-title" id="workflow-editor-title">${workflow ? `Edit ${esc(workflow.name)}` : 'Create a workflow'}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close workflow editor">${icon('close', 18)}</button>
    </header>
    <form class="sheet-body workflow-editor-body" id="workflow-form" novalidate>
      <div class="workflow-editor-grid">
        <label class="field"><span class="field-label">Workflow name</span><input id="workflow-name" type="text" maxlength="80" value="${esc(draft.name)}" placeholder="e.g. Website evening session" autocomplete="off" /></label>
        <label class="field"><span class="field-label">Description <span class="opt">Optional</span></span><input id="workflow-description" type="text" maxlength="800" value="${esc(draft.description)}" placeholder="What is this routine for?" autocomplete="off" /></label>
      </div>
      <label class="switch-row workflow-enabled-row" for="workflow-enabled">
        <span class="switch-copy"><span class="switch-title">Workflow enabled</span><span class="switch-desc">Disabled workflows stay saved and editable, but beast skips them and marks them clearly.</span></span>
        <span class="switch-control"><input id="workflow-enabled" type="checkbox" role="switch" ${draft.enabled ? 'checked' : ''} /><span class="switch-track" aria-hidden="true"><span class="switch-thumb"></span></span></span>
      </label>
      <div class="settings-subsection">
        <div class="settings-subhead"><h4>Actions</h4><span class="fine">Checked before every run</span></div>
        <div id="workflow-actions">${actionsEditorMarkup(draft)}</div>
        <button type="button" class="btn btn-outline btn-small" id="workflow-add-action">${icon('plus', 14)} Add action</button>
        <p class="field-help">Safe actions only: workflows do not accept .bat or .cmd shell scripts, command arguments, or arbitrary shell commands.</p>
      </div>
      <p class="form-error" id="workflow-form-error" role="alert" hidden></p>
      <footer class="capture-foot workflow-editor-foot">
        <p class="foot-note">Opening apps and folders works in the desktop app. Web links also open in a browser tab.</p>
        <div class="foot-actions">
          <button type="button" class="btn btn-outline" data-close-modal>Cancel</button>
          <button type="submit" class="btn btn-accent" id="workflow-save">${workflow ? 'Save workflow' : 'Create workflow'}</button>
        </div>
      </footer>
    </form>
  </section>`;

  openBaseModal({
    kind: 'workflow-editor',
    html,
    trigger,
    initialFocus: '#workflow-name',
    onReady: (layer, signal, modal) => {
      const form = layer.querySelector('#workflow-form');
      const actionsMount = layer.querySelector('#workflow-actions');
      const errorElement = layer.querySelector('#workflow-form-error');
      const saveButton = layer.querySelector('#workflow-save');
      let busy = false;

      const showError = (message) => {
        errorElement.textContent = message || '';
        errorElement.hidden = !message;
      };
      const rerenderActions = () => {
        actionsMount.innerHTML = actionsEditorMarkup(draft);
      };
      const actionFromEvent = (event) => {
        const row = event.target instanceof Element ? event.target.closest('[data-action-index]') : null;
        if (!row) return null;
        const index = Number(row.dataset.actionIndex);
        return Number.isInteger(index) && draft.actions[index] ? { row, index, action: draft.actions[index] } : null;
      };
      const syncActionFields = (row, action) => {
        const type = row.querySelector('[data-action-type]')?.value;
        if (type && ACTION_LABELS[type]) action.type = type;
        const enabled = row.querySelector('[data-action-enabled]');
        if (enabled) action.enabled = enabled.checked;
        const label = row.querySelector('[data-action-label]');
        if (label) action.label = label.value;
        const target = row.querySelector('[data-action-target]');
        if (target) action.target = target.value;
        const launcher = row.querySelector('[data-action-launcher]');
        if (launcher) action.launcherId = launcher.value;
      };

      actionsMount.addEventListener('change', (event) => {
        const info = actionFromEvent(event);
        if (!info) return;
        const target = event.target;
        if (target.matches('[data-action-type]')) {
          info.action.type = target.value;
          info.action.target = '';
          info.action.launcherId = '';
          rerenderActions();
          return;
        }
        if (target.matches('[data-action-launcher]')) {
          info.action.launcherId = target.value;
          if (target.value) {
            info.action.target = '';
            const targetInput = info.row.querySelector('[data-action-target]');
            if (targetInput) targetInput.value = '';
          }
          return;
        }
        syncActionFields(info.row, info.action);
      });
      actionsMount.addEventListener('input', (event) => {
        const info = actionFromEvent(event);
        if (info) syncActionFields(info.row, info.action);
      });
      actionsMount.addEventListener('click', async (event) => {
        const target = event.target instanceof Element ? event.target : null;
        if (!target) return;
        const info = actionFromEvent(event);
        if (!info) return;
        if (target.closest('[data-action-remove]')) {
          draft.actions.splice(info.index, 1);
          rerenderActions();
          return;
        }
        if (target.closest('[data-action-up]')) {
          syncActionFields(info.row, info.action);
          if (info.index > 0) {
            [draft.actions[info.index - 1], draft.actions[info.index]] = [draft.actions[info.index], draft.actions[info.index - 1]];
            rerenderActions();
          }
          return;
        }
        if (target.closest('[data-action-down]')) {
          syncActionFields(info.row, info.action);
          if (info.index < draft.actions.length - 1) {
            [draft.actions[info.index + 1], draft.actions[info.index]] = [draft.actions[info.index], draft.actions[info.index + 1]];
            rerenderActions();
          }
          return;
        }
        if (target.closest('[data-action-browse]')) {
          if (!isDesktop()) {
            showToast('Folder browsing works in the desktop app. You can type the folder path here.', { duration: 5500 });
            return;
          }
          try {
            const picked = await invokeTauri('pick_project_path', { kind: 'folder' });
            if (picked && state.modal === modal) {
              info.action.target = picked;
              const input = info.row.querySelector('[data-action-target]');
              if (input) input.value = picked;
            }
          } catch (error) {
            showToast(typeof error === 'string' ? error : error?.message || 'Could not open the folder picker.', { duration: 5000 });
          }
        }
      });
      layer.querySelector('#workflow-add-action')?.addEventListener('click', () => {
        draft.actions.push({ _key: `a${++actionKey}`, type: 'open_url', label: '', target: '', launcherId: '', enabled: true });
        rerenderActions();
      }, { signal });

      form.addEventListener('submit', async (event) => {
        event.preventDefault();
        if (busy) return;
        draft.name = layer.querySelector('#workflow-name')?.value.trim() || '';
        draft.description = layer.querySelector('#workflow-description')?.value.trim() || '';
        draft.enabled = Boolean(layer.querySelector('#workflow-enabled')?.checked);
        if (!draft.name) {
          showError('Give this workflow a name.');
          layer.querySelector('#workflow-name')?.focus();
          return;
        }
        const actions = draft.actions.map((action) => ({
          type: action.type,
          label: action.label.trim(),
          target: action.target.trim(),
          launcherId: action.launcherId || '',
          enabled: action.enabled !== false,
        }));
        for (const [index, action] of actions.entries()) {
          if (action.type === 'open_url' && !action.target) {
            showError(`Step ${index + 1} needs a web address.`);
            return;
          }
          if (action.type === 'open_folder' && !action.target) {
            showError(`Step ${index + 1} needs a folder path.`);
            return;
          }
          if (action.type === 'open_app' && !action.launcherId && !action.target) {
            showError(`Step ${index + 1} needs a game, app, or executable path.`);
            return;
          }
        }
        showError('');
        busy = true;
        modal.busy = true;
        saveButton.disabled = true;
        const original = saveButton.textContent;
        saveButton.textContent = 'Saving…';
        try {
          const payload = {
            name: draft.name,
            description: draft.description,
            enabled: draft.enabled,
            actions,
          };
          if (workflow?.id) await updateWorkflow(workflow.id, payload);
          else await createWorkflow(payload);
          closeBaseModal({ restoreFocus: false, force: true });
          rerender();
          showToast(workflow ? `Workflow “${payload.name}” saved.` : `Workflow “${payload.name}” created.`);
        } catch (error) {
          busy = false;
          modal.busy = false;
          saveButton.disabled = false;
          saveButton.textContent = original;
          showError(error?.message || 'Could not save this workflow. Try again.');
        }
      }, { signal });
    },
  });
}

export function runWorkflowPreview(workflow, trigger = null) {
  if (!workflow) return;
  if (!state.launcher.loaded) ensureLauncher().catch(() => {});
  const actions = workflow.actions || [];
  const html = `<section class="modal sheet-modal workflow-preview-modal" role="dialog" aria-modal="true" aria-labelledby="workflow-preview-title">
    <header class="sheet-head">
      <div>
        <p class="eyebrow">Workflow preview <span class="eyebrow-slash">/</span> Review before running</p>
        <h2 class="sheet-title" id="workflow-preview-title">${esc(workflow.name)}</h2>
      </div>
      <button type="button" class="icon-btn" data-close-modal aria-label="Close preview">${icon('close', 18)}</button>
    </header>
    <div class="sheet-body workflow-preview-body">
      ${workflow.description ? `<p class="settings-lede">${esc(workflow.description)}</p>` : ''}
      ${workflow.enabled === false ? `<p class="form-error" role="alert">This workflow is disabled. Enable it before running.</p>` : ''}
      <p class="field-help">This is the exact list beast will run, in order. Disabled steps are skipped. You can edit the workflow before running.</p>
      <ol class="workflow-preview-list">
        ${actions.length
          ? actions
              .map((action, index) => {
                const resolved = resolvedActionTarget(action);
                return `<li class="workflow-preview-step${action.enabled === false ? ' is-off' : ''}" data-preview-step="${index}">
                  <span class="workflow-step-no">${index + 1}</span>
                  <div><strong>${esc(action.label || actionTypeLabel(action.type))}</strong><span class="workflow-preview-type">${esc(actionTypeLabel(action.type))}${action.enabled === false ? ' · disabled, skipped' : ''}</span><p class="workflow-preview-target">${esc(resolved.target)}</p>${resolved.missing ? '<p class="form-error">This target is missing or no longer available.</p>' : ''}</div>
                  <span class="workflow-step-status" data-step-status="${index}"></span>
                </li>`;
              })
              .join('')
          : '<li class="workflow-preview-empty">No actions in this workflow yet.</li>'}
      </ol>
      <p class="form-error" id="workflow-run-error" role="alert" hidden></p>
    </div>
    <footer class="sheet-foot">
      <p class="foot-note">Nothing runs until you press Run.</p>
      <div class="foot-actions">
        <button type="button" class="btn btn-outline" id="workflow-preview-edit">${icon('pencil', 14)} Edit workflow</button>
        <button type="button" class="btn btn-accent" id="workflow-run-confirm" ${workflow.enabled === false || !actions.some((action) => action.enabled !== false) ? 'disabled' : ''}>${icon('play', 14)} Run ${actions.filter((action) => action.enabled !== false).length} enabled ${actions.filter((action) => action.enabled !== false).length === 1 ? 'step' : 'steps'}</button>
      </div>
    </footer>
  </section>`;

  openBaseModal({
    kind: 'workflow-preview',
    html,
    trigger,
    initialFocus: '#workflow-run-confirm',
    onReady: (layer, signal, modal) => {
      const runButton = layer.querySelector('#workflow-run-confirm');
      const errorElement = layer.querySelector('#workflow-run-error');
      layer.querySelector('#workflow-preview-edit')?.addEventListener('click', () => {
        closeBaseModal({ restoreFocus: false, force: true });
        openWorkflowEditor(workflow, trigger);
      }, { signal });
      const showError = (message) => {
        errorElement.textContent = message || '';
        errorElement.hidden = !message;
      };
      runButton?.addEventListener('click', async () => {
        if (runButton.disabled) return;
        showError('');
        modal.busy = true;
        runButton.disabled = true;
        const original = runButton.innerHTML;
        runButton.textContent = 'Running…';
        let done = 0;
        const failures = [];
        const enabledActions = actions.filter((action) => action.enabled !== false);
        for (const action of enabledActions) {
          const index = actions.indexOf(action);
          const status = layer.querySelector(`[data-step-status="${index}"]`);
          if (status) {
            status.textContent = 'Running…';
            status.className = 'workflow-step-status is-running';
          }
          try {
            await runWorkflowAction(action);
            done += 1;
            if (status) {
              status.textContent = 'Done';
              status.className = 'workflow-step-status is-done';
            }
          } catch (error) {
            const message = typeof error === 'string' ? error : error?.message || 'Could not run this step.';
            failures.push(message);
            if (status) {
              status.textContent = 'Failed';
              status.className = 'workflow-step-status is-failed';
              status.title = message;
            }
          }
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        modal.busy = false;
        runButton.innerHTML = original;
        runButton.disabled = false;
        if (failures.length) {
          showError(`${done} of ${enabledActions.length} steps ran. ${failures[0]}`);
          showToast(`${done} of ${enabledActions.length} workflow steps ran. ${failures.length} failed.`, { duration: 7000 });
        } else if (done) {
          showToast(`Ran ${done} ${done === 1 ? 'workflow step' : 'workflow steps'} from “${workflow.name}”.`);
          showError('');
        }
      }, { signal });
    },
  });
}

async function runWorkflowAction(action) {
  if (action.type === 'open_folder') {
    if (!isDesktop()) throw new Error('Opening folders works in the beast desktop app.');
    await invokeTauri('open_folder', { path: action.target });
    return;
  }
  if (action.type === 'open_url') {
    if (isDesktop()) {
      await invokeTauri('launch_target', { target: action.target, args: null, workingDir: null });
    } else {
      const opened = window.open(action.target, '_blank', 'noopener');
      if (!opened) throw new Error('The browser blocked the new tab. Allow pop-ups for beast and try again.');
    }
    return;
  }
  if (action.type === 'open_app') {
    const entry = action.launcherId ? state.launcher.entries.find((item) => item.id === action.launcherId) : null;
    if (action.launcherId && !entry && !action.target) throw new Error('The linked game or app was removed from Games & Apps.');
    const target = entry?.target || action.target;
    if (!target) throw new Error('No app or game target is set.');
    const isWebLink = /^https?:\/\//i.test(target);
    if (!isDesktop()) {
      if (isWebLink) {
        const opened = window.open(target, '_blank', 'noopener');
        if (!opened) throw new Error('The browser blocked the new tab. Allow pop-ups for beast and try again.');
        return;
      }
      throw new Error('Opening installed apps works in the beast desktop app.');
    }
    await invokeTauri('launch_target', {
      target,
      args: entry?.args || null,
      workingDir: entry?.workingDir || null,
    });
    if (entry?.id) {
      try {
        await api(`/api/launcher/${encodeURIComponent(entry.id)}/launched`, { method: 'POST' });
      } catch {
        /* launching succeeded even if the counter update failed */
      }
    }
    return;
  }
  throw new Error('Unknown workflow action.');
}

export function handleWorkflowsClick(event) {
  const target = event.target instanceof Element ? event.target : null;
  if (!target) return false;
  if (target.closest('[data-workflow-new]')) {
    openWorkflowEditor(null, target.closest('[data-workflow-new]'));
    return true;
  }
  if (target.closest('[data-workflow-retry]')) {
    state.hub.loaded = false;
    ensureHub().then(() => rerender());
    return true;
  }
  const edit = target.closest('[data-workflow-edit]');
  if (edit) {
    const workflow = workflowById(edit.dataset.workflowEdit);
    if (workflow) openWorkflowEditor(workflow, edit);
    return true;
  }
  const preview = target.closest('[data-workflow-preview]');
  if (preview) {
    const workflow = workflowById(preview.dataset.workflowPreview);
    if (workflow) runWorkflowPreview(workflow, preview);
    return true;
  }
  const toggle = target.closest('[data-workflow-toggle]');
  if (toggle) {
    const workflow = workflowById(toggle.dataset.workflowToggle);
    if (!workflow) return true;
    const next = workflow.enabled === false;
    toggle.disabled = true;
    updateWorkflow(workflow.id, { enabled: next })
      .then(() => {
        rerender();
        showToast(next ? `Workflow “${workflow.name}” enabled.` : `Workflow “${workflow.name}” disabled.`);
      })
      .catch((error) => {
        toggle.disabled = false;
        showToast(error?.message || 'Could not change this workflow.', { duration: 5500 });
      });
    return true;
  }
  const remove = target.closest('[data-workflow-delete]');
  if (remove) {
    const workflow = workflowById(remove.dataset.workflowDelete);
    if (!workflow) return true;
    openConfirm({
      eyebrow: 'Workflows',
      title: `Delete “${workflow.name}”?`,
      bodyHtml: `<p>This removes the workflow and its action list. Apps, folders, links, and projects are not changed.</p>`,
      confirmLabel: 'Delete workflow',
      onConfirm: async () => {
        await deleteWorkflow(workflow.id);
        rerender();
        showToast(`Workflow “${workflow.name}” deleted.`);
      },
    });
    return true;
  }
  const up = target.closest('[data-workflow-up]');
  const down = target.closest('[data-workflow-down]');
  if (up || down) {
    const id = (up || down).dataset.workflowUp || (up || down).dataset.workflowDown;
    const list = [...(state.hub.workflows || [])];
    const index = list.findIndex((workflow) => workflow.id === id);
    if (index < 0) return true;
    const other = up ? index - 1 : index + 1;
    if (other < 0 || other >= list.length) return true;
    [list[index], list[other]] = [list[other], list[index]];
    reorderWorkflows(list.map((workflow) => workflow.id))
      .then(() => rerender())
      .catch((error) => showToast(error?.message || 'Could not reorder workflows.', { duration: 5000 }));
    return true;
  }
  return false;
}
