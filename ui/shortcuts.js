// Shortcuts every tool shares: Ctrl+S (Cmd+S on a Mac) presses the Save button instead of the browser's
// "save page".

/** @param {HTMLElement} saveButton */
export function bindSaveShortcut(saveButton) {
  addEventListener(
    'keydown',
    (e) => {
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && !e.altKey && e.key.toLowerCase() === 's') {
        e.preventDefault();
        e.stopPropagation();
        saveButton.click();
      }
    },
    { capture: true },
  );
}
