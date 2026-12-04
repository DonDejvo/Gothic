// File > Build Game: pick the platforms, build (in the background on the server, server/buildGame.js), watch the
// progress, open the output folder. Closing the dialog doesn't stop a build; opening it again shows its progress.

const $ = (id) => /** @type {HTMLElement} */ (document.getElementById(id));

const TARGETS = [
  { id: 'windows', title: 'Windows', hint: 'App: double-click <Name>.exe (x64). About 440 MB.' },
  { id: 'linux', title: 'Linux', hint: 'App: .tar.gz (x64), needs a Vulkan graphics driver. About 175 MB.' },
  { id: 'macos', title: 'macOS', hint: 'Apps for Apple Silicon + Intel (.zip each), unsigned: right-click > Open the first time. About 170 MB each.' },
  { id: 'android', title: 'Android', hint: 'App: <name>.apk with the game inside, works offline. Copy it to the phone and open it to install (allow installing from this source). Needs Android Studio on this PC.' },
  { id: 'web', title: 'Web (browsers, iPhone)', hint: 'Web app: put the web folder on an HTTPS site, open it on the phone, Add to Home Screen. About 80 MB.' },
];
const REMEMBER = 'engine.buildTargets';

let polling = 0;
let output = '';

/**
 * @param {{ beforeBuild: () => Promise<boolean> }} options  beforeBuild: save unsaved edits (false = don't build)
 */
export async function openBuildDialog({ beforeBuild }) {
  const dialog = /** @type {HTMLDialogElement} */ ($('build-dialog'));
  const checks = renderTargets();
  const start = /** @type {HTMLButtonElement} */ ($('build-start'));
  const status = await fetch('/api/build').then((r) => r.json()).catch(() => null);
  output = status?.output ?? '';
  $('build-output').textContent = output || '(no project open)';
  $('build-close').onclick = () => dialog.close();
  $('build-open').onclick = () => void fetch('/api/reveal', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ path: output }) });
  start.onclick = async () => {
    const targets = TARGETS.filter((t) => checks.get(t.id)?.checked).map((t) => t.id);
    if (!targets.length) return showResult('Pick at least one platform.', true);
    try {
      localStorage.setItem(REMEMBER, JSON.stringify(targets));
    } catch {
      /* not remembered */
    }
    if (!(await beforeBuild())) return;
    const res = await fetch('/api/build', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ targets }) })
      .then((r) => r.json())
      .catch((err) => ({ error: String(err) }));
    if (res.error) return showResult(res.error, true);
    watch();
  };
  $('build-result').hidden = true;
  $('build-progress').hidden = true;
  if (status?.job) show(status.job);
  if (status?.job?.running) watch();
  setRunning(!!status?.job?.running);
  dialog.showModal();
}

/** The platform checkboxes (the last choice remembered on this device; first time: Windows + phones). */
function renderTargets() {
  let chosen = ['windows', 'web'];
  try {
    chosen = JSON.parse(localStorage.getItem(REMEMBER) ?? 'null') ?? chosen;
  } catch {
    /* defaults */
  }
  const checks = new Map();
  $('build-targets').replaceChildren(
    ...TARGETS.map((t) => {
      const box = document.createElement('input');
      box.type = 'checkbox';
      box.checked = chosen.includes(t.id);
      checks.set(t.id, box);
      const label = document.createElement('label');
      const title = document.createElement('span');
      title.textContent = t.title;
      const hint = document.createElement('span');
      hint.className = 'hint';
      hint.textContent = t.hint;
      label.append(box, title, hint);
      return label;
    }),
  );
  return checks;
}

function setRunning(running) {
  /** @type {HTMLButtonElement} */ ($('build-start')).disabled = running;
  for (const box of $('build-targets').querySelectorAll('input')) /** @type {HTMLInputElement} */ (box).disabled = running;
  $('build-start').textContent = running ? 'Building…' : 'Build';
}

/** Poll the build's progress until it ends (also while the dialog is closed: it shows the state when opened). */
function watch() {
  clearInterval(polling);
  setRunning(true);
  $('build-result').hidden = true;
  const tick = async () => {
    const s = await fetch('/api/build').then((r) => r.json()).catch(() => null);
    if (!s?.job) return;
    show(s.job);
    if (!s.job.running) {
      clearInterval(polling);
      setRunning(false);
    }
  };
  polling = window.setInterval(tick, 400);
  void tick();
}

/** @param {{ running: boolean, progress: number, step: string, done: string[], result: any, error: string | null }} job */
function show(job) {
  $('build-progress').hidden = false;
  /** @type {HTMLProgressElement} */ ($('build-bar')).value = job.running ? job.progress : job.error ? job.progress : 1;
  $('build-step').textContent = job.running ? `${job.step} ${Math.round(job.progress * 100)}%` : job.error ? 'Build failed' : 'Done';
  $('build-done').replaceChildren(
    ...job.done.map((d) => {
      const li = document.createElement('li');
      li.textContent = d;
      return li;
    }),
  );
  if (job.running) return;
  if (job.error) return showResult(job.error, true);
  if (job.result) {
    const gb = (b) => (b > 1073741824 ? `${(b / 1073741824).toFixed(1)} GB` : `${Math.round(b / 1048576)} MB`);
    const lines = job.result.made.map((m) => `• ${m}`);
    showResult(`Built (${gb(job.result.bytes)}) in ${job.result.dir}:\n${lines.join('\n')}`, false);
  }
}

function showResult(text, isError) {
  const el = $('build-result');
  el.hidden = false;
  el.textContent = text;
  el.classList.toggle('error', isError);
}
