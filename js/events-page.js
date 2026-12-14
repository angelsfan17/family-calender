/*
 * events-page.js — the phone page (events.html): see upcoming added events, add and edit them.
 * Uses the same proxy address and access key as the wall app, saved on the phone.
 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const SETTINGS_KEY = 'wallcal.settings.v1';

  const loadSettings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { return {}; } };
  let settings = loadSettings();

  // Events use the chores People list for "Who".
  Chores.Store.init(() => settings);
  Chores.configure({ weekStart: () => Number(settings.weekStart || 0) });
  Events.Store.init(() => settings);
  Events.configure({ use24h: () => !!settings.use24h, onChange: render });
  Chores.Store.onChange(render);

  function render() {
    Events.renderUpcoming($('#np-upcoming'));
    $('#np-status').textContent = Events.Store.status === 'synced' ? '' : Events.Store.describe().replace('this device', 'this phone');
  }

  $('#np-upcoming').onclick = (e) => {
    const row = e.target.closest('[data-id]');
    const ev = row && Events.get(row.dataset.id);
    if (ev) Events.Editor.open(ev);
  };
  $('#np-add').onclick = () => Events.Editor.open(null);

  function showSetup(show) {
    $('#np-setup').classList.toggle('hidden', !show);
    if (show) { $('#np-proxy').value = settings.proxyUrl || ''; $('#np-key').value = settings.accessKey || ''; }
  }
  $('#np-settings').onclick = () => showSetup(true);
  $('#np-cancel').onclick = () => showSetup(false);
  $('#np-save').onclick = () => {
    settings = loadSettings(); // keep anything else stored here (the other phone pages share these)
    settings.proxyUrl = $('#np-proxy').value.trim();
    settings.accessKey = $('#np-key').value.trim();
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    showSetup(false);
    syncAll();
  };

  const syncAll = () => { Chores.Store.sync(); Events.Store.sync(); };
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') syncAll(); });
  setInterval(() => { if (document.visibilityState === 'visible') syncAll(); }, 30000);

  render();
  if (!settings.proxyUrl) showSetup(true);
  syncAll();
})();
