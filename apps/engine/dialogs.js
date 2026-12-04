// Small modal dialogs of the shell (the page can't rely on alert / confirm).

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * Ask with buttons; resolves with the label pressed (Esc = the first one).
 * @param {string} title
 * @param {string} text
 * @param {string[]} buttons  last = the main action
 */
export function ask(title, text, buttons) {
  const dialog = /** @type {HTMLDialogElement} */ ($('message-dialog'));
  $('message-title').textContent = title;
  $('message-text').textContent = text;
  $('message-buttons').replaceChildren(
    ...buttons.map((label, i) => {
      const b = document.createElement('button');
      b.value = label;
      b.textContent = label;
      if (i === buttons.length - 1) b.className = 'primary';
      return b;
    }),
  );
  dialog.returnValue = '';
  dialog.showModal();
  return new Promise((resolve) => dialog.addEventListener('close', () => resolve(dialog.returnValue || buttons[0]), { once: true }));
}

/** @param {string} title @param {string} text */
export function showMessage(title, text) {
  return ask(title, text, ['OK']);
}
