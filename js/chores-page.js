/*
 * chores-page.js — the phone page (chores.html): see today's chores, check them off, add and edit chores.
 * Uses the same proxy address and access key as the wall app, saved on the phone.
 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const SETTINGS_KEY = 'wallcal.settings.v1';

  const loadSettings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { return {}; } };
  let settings = loadSettings();

  Chores.Store.init(() => settings);
  Chores.configure({ weekStart: () => Number(settings.weekStart || 0), onChange: render });
  Chores.wireBoard($('#np-board'));

  function render() {
    Chores.renderBoard($('#np-board'));
    $('#np-status').textContent = Chores.Store.status === 'synced' ? '' : Chores.Store.describe().replace('this device', 'this phone');
  }

  function showSetup(show) {
    $('#np-setup').classList.toggle('hidden', !show);
    if (show) { $('#np-proxy').value = settings.proxyUrl || ''; $('#np-key').value = settings.accessKey || ''; }
  }
  $('#np-settings').onclick = () => showSetup(true);
  $('#np-cancel').onclick = () => showSetup(false);
  $('#np-save').onclick = () => {
    settings = loadSettings(); // keep anything else stored here (the notes page shares these)
    settings.proxyUrl = $('#np-proxy').value.trim();
    settings.accessKey = $('#np-key').value.trim();
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(settings));
    showSetup(false);
    Chores.Store.sync();
  };

  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') { Chores.Store.sync(); render(); } });
  setInterval(() => { if (document.visibilityState === 'visible') Chores.Store.sync(); }, 30000);

  render();
  if (!settings.proxyUrl) showSetup(true);
  Chores.Store.sync();
})();
