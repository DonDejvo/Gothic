// Folder browser for File > Open Project / New Project. The browser can't see disk paths, so the backend lists
// folders (GET /api/fs). Open: pick a project folder (has project.json). New: pick the parent folder + a name.

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

/**
 * @param {'open' | 'new'} mode
 * @param {string} [near]  start next to this folder (the open project)
 * @returns {Promise<{ path: string, name?: string } | null>}
 */
export function openFolderDialog(mode, near) {
  const dialog = /** @type {HTMLDialogElement} */ ($('folder-dialog'));
  const pathInput = /** @type {HTMLInputElement} */ ($('folder-path'));
  const nameInput = /** @type {HTMLInputElement} */ ($('folder-name'));
  const ok = /** @type {HTMLButtonElement} */ ($('folder-ok'));
  $('folder-title').textContent = mode === 'open' ? 'Open Project' : 'New Project';
  $('folder-name-row').hidden = mode !== 'new';
  ok.textContent = mode === 'open' ? 'Open' : 'Create';
  nameInput.value = '';
  /** @type {any} */
  let listing = null;
  let selected = ''; // a project folder clicked in the list (open mode)

  const update = () => {
    if (mode === 'open') {
      const target = selected || (listing?.project ? listing.path : '');
      ok.disabled = !target;
      $('folder-note').textContent = target ? `Project: ${target}` : 'Choose a folder with a project (marked "Project").';
    } else {
      const name = nameInput.value.trim();
      ok.disabled = !name || !listing;
      $('folder-note').textContent = name && listing ? `Creates ${listing.path}${/[\\/]$/.test(listing.path) ? '' : listing.path.includes('\\') ? '\\' : '/'}${name}` : 'Choose where the project folder goes, and its name.';
    }
  };

  const go = async (path) => {
    const res = await fetch(`/api/fs?path=${encodeURIComponent(path ?? '')}`, { cache: 'no-store' });
    const data = await res.json();
    if (!res.ok) {
      $('folder-note').textContent = data.error;
      return;
    }
    listing = data;
    selected = '';
    pathInput.value = data.path;
    $('folder-roots').replaceChildren(
      ...data.roots.map((r) => {
        const b = document.createElement('button');
        b.type = 'button';
        b.textContent = r.name;
        b.onclick = () => go(r.path);
        return b;
      }),
    );
    $('folder-list').replaceChildren(
      ...data.dirs.map((d) => {
        const row = document.createElement('div');
        row.innerHTML = `<span>📁 ${d.name.replace(/</g, '&lt;')}</span>${d.project ? '<span class="tag">Project</span>' : ''}`;
        row.title = mode === 'open' && d.project ? 'Click to select, double-click to open' : 'Double-click to enter';
        row.onclick = () => {
          if (mode !== 'open' || !d.project) return;
          for (const r of $('folder-list').children) r.classList.remove('selected');
          row.classList.add('selected');
          selected = d.path;
          update();
        };
        row.ondblclick = () => (mode === 'open' && d.project ? finish(d.path) : go(d.path));
        return row;
      }),
    );
    update();
  };

  /** @type {(v: { path: string, name?: string } | null) => void} */
  let resolve = () => {};
  const finish = (path) => {
    resolve(mode === 'open' ? { path } : { path: listing.path, name: nameInput.value.trim() });
    resolve = () => {};
    dialog.close();
  };
  ok.onclick = () => (mode === 'open' ? finish(selected || listing.path) : finish(''));
  $('folder-up').onclick = () => listing?.parent && go(listing.parent);
  $('folder-go').onclick = () => go(pathInput.value);
  pathInput.onkeydown = (e) => {
    if (e.key === 'Enter') {
      e.preventDefault();
      void go(pathInput.value);
    }
  };
  nameInput.oninput = update;
  nameInput.onkeydown = (e) => {
    if (e.key !== 'Enter') return;
    e.preventDefault(); // would submit the form = close the dialog
    if (!ok.disabled) finish('');
  };
  dialog.addEventListener('close', () => resolve(null), { once: true });
  dialog.showModal();
  void go(near ? near.replace(/[\\/][^\\/]*[\\/]?$/, '') : '');
  return new Promise((r) => (resolve = r));
}
