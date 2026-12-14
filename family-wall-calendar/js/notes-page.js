/*
 * notes-page.js — the phone page (notes.html): see, add and edit the wall's sticky notes.
 * Uses the same proxy address and access key as the wall app, saved on the phone.
 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const SETTINGS_KEY = 'wallcal.settings.v1';

  const loadSettings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { return {}; } };
  let settings = loadSettings();

  Notes.Store.init(() => settings);

  function render() {
    const notes = Notes.Store.list().sort((a, b) => b.updatedAt - a.updatedAt);
    const grid = $('#np-grid');
    grid.innerHTML = notes.map(n =>
      `<button class="np-note" data-id="${n.id}" style="background:${n.color};--rot:${Notes.tilt(n.id)}deg"><canvas></canvas></button>`).join('');
    const first = grid.querySelector('.np-note');
    const size = first ? first.clientWidth : 0;
    grid.querySelectorAll('.np-note').forEach((el, i) => Notes.render(el.querySelector('canvas'), notes[i], size));
    $('#np-empty').classList.toggle('hidden', notes.length > 0);

    const st = $('#np-status');
    st.textContent = Notes.Store.status === 'synced' ? '' : Notes.Store.describe().replace('this device', 'this phone');
  }

  function open(note, isNew) {
    Notes.Editor.open(note, {
      isNew,
      onSave: (n) => Notes.Store.put(n),
      onDelete: (n) => Notes.Store.remove(n.id)
    });
  }

  function showSetup(show) {
    $('#np-setup').classList.toggle('hidden', !show);
    if (show) { $('#np-proxy').value = settings.proxyUrl || ''; $('#np-key').value = settings.accessKey || ''; }
  }

  $('#np-grid').addEventListener('click', (e) => {
    const b = e.target.closest('.np-note');
    if (b && Notes.Store.notes[b.dataset.id]) open(Notes.Store.notes[b.dataset.id], false);
  });
  // New notes from a phone land somewhere near the middle of the wall; drag them on the iPad if needed.
  $('#np-add').onclick = () => open(Notes.Store.newNote(0.15 + Math.random() * 0.55, 0.1 + Math.random() * 0.5), true);
  $('#np-settings').onclick = () => showSetup(true);
  $('#np-cancel').onclick = () => showSetup(false);
  $('#np-save').onclick = () => {
    settings = loadSettings(); // keep anything else stored here
    settings.proxyUrl = $('#np-proxy').value.trim();
    settings.accessKey = $('#np-key').value.trim();
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    showSetup(false);
    Notes.Store.sync();
  };

  Notes.Store.onChange(render);
  window.addEventListener('resize', render);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Notes.Store.sync(); });
  setInterval(() => { if (document.visibilityState === 'visible') Notes.Store.sync(); }, 30000);

  render();
  if (!settings.proxyUrl) showSetup(true);
  Notes.Store.sync();
})();
