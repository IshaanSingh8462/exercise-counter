import { PoseEngine } from './engine.js';
import { EXERCISES } from './exerciseTabs.js';
import { TabPanel } from './tabPanel.js';

const engine = new PoseEngine();

const modelStatusEl = document.getElementById('modelStatus');
engine.onStatus((text) => {
  modelStatusEl.textContent = text;
});

const tabBar = document.getElementById('tabBar');
const panelHost = document.getElementById('panelHost');
const template = document.getElementById('panelTemplate');

const panels = new Map(); // id -> TabPanel
const tabButtons = new Map(); // id -> <button>

for (const def of EXERCISES) {
  // Tab button
  const btn = document.createElement('button');
  btn.type = 'button';
  btn.className = 'tab-btn';
  btn.id = `tab-${def.id}`;
  btn.setAttribute('role', 'tab');
  btn.setAttribute('aria-controls', `panel-${def.id}`);
  btn.textContent = def.tabLabel;
  btn.addEventListener('click', () => selectTab(def.id));
  tabBar.append(btn);
  tabButtons.set(def.id, btn);

  // Panel (cloned from the template so the markup lives in one place)
  const root = template.content.firstElementChild.cloneNode(true);
  root.id = `panel-${def.id}`;
  root.setAttribute('role', 'tabpanel');
  root.setAttribute('aria-labelledby', `tab-${def.id}`);
  root.hidden = true;
  panelHost.append(root);
  panels.set(def.id, new TabPanel(def, engine, root));
}

let currentId = null;

function selectTab(id) {
  if (!panels.has(id) || id === currentId) return;
  if (currentId) panels.get(currentId).deactivate();
  currentId = id;
  panels.get(id).activate();
  for (const [tid, btn] of tabButtons) {
    const selected = tid === id;
    btn.setAttribute('aria-selected', String(selected));
    btn.tabIndex = selected ? 0 : -1;
  }
  history.replaceState(null, '', `#${id}`);
}

// Left/right arrow keys move between tabs (standard tab-bar behaviour).
tabBar.addEventListener('keydown', (e) => {
  if (e.key !== 'ArrowRight' && e.key !== 'ArrowLeft') return;
  const ids = EXERCISES.map((d) => d.id);
  const i = ids.indexOf(currentId);
  const next = ids[(i + (e.key === 'ArrowRight' ? 1 : ids.length - 1)) % ids.length];
  selectTab(next);
  tabButtons.get(next).focus();
});

// Back/forward buttons and manual edits to the #hash switch tabs too.
window.addEventListener('hashchange', () => selectTab(location.hash.slice(1)));

const initial = location.hash.slice(1);
selectTab(panels.has(initial) ? initial : EXERCISES[0].id);
