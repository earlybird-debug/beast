/* Small tag editor used by Capture and Item details. Tags stay lowercase and unique. */

import { esc, icon, normTag } from './utils.js';

export function createTagEditor({
  tags = [],
  onChange = () => {},
  placeholder = 'Add a tag…',
  inputId = '',
} = {}) {
  let values = [...tags];
  const wrapper = document.createElement('div');
  wrapper.className = 'tag-editor';

  const chips = document.createElement('span');
  chips.className = 'tag-chips';

  const input = document.createElement('input');
  input.type = 'text';
  input.className = 'tag-input';
  input.autocomplete = 'off';
  input.placeholder = placeholder;
  input.setAttribute('aria-label', 'Add a tag');
  if (inputId) input.id = inputId;

  wrapper.append(chips, input);

  function refresh() {
    chips.innerHTML = values
      .map(
        (tag, index) =>
          `<span class="tag-chip"><span>${esc(tag)}</span><button type="button" class="tag-remove" data-tag-index="${index}" aria-label="Remove ${esc(tag)}">${icon('close', 12)}</button></span>`
      )
      .join('');
    input.placeholder = values.length ? 'Add another…' : placeholder;
  }

  function commit(raw, refocus = true) {
    const parts = String(raw ?? '').split(',');
    let added = false;
    for (const part of parts) {
      const tag = normTag(part);
      if (!tag || values.includes(tag) || values.length >= 20) continue;
      values.push(tag);
      added = true;
    }
    input.value = '';
    refresh();
    if (added) onChange([...values]);
    if (refocus && input.isConnected) input.focus();
  }

  input.addEventListener('keydown', (event) => {
    if (event.key === 'Enter' || event.key === ',') {
      event.preventDefault();
      commit(input.value);
    } else if (event.key === 'Backspace' && !input.value && values.length) {
      values.pop();
      refresh();
      onChange([...values]);
    }
  });

  input.addEventListener('blur', () => {
    if (input.value.trim()) commit(input.value, false);
  });

  chips.addEventListener('click', (event) => {
    const button = event.target.closest('[data-tag-index]');
    if (!button) return;
    event.preventDefault();
    values.splice(Number(button.dataset.tagIndex), 1);
    refresh();
    onChange([...values]);
    input.focus();
  });

  refresh();

  return {
    element: wrapper,
    getTags: () => [...values],
    setTags(next) {
      values = [...next];
      refresh();
    },
    refresh,
    focus: () => input.focus(),
  };
}
