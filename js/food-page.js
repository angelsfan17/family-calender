/*
 * food-page.js — the phone page (food.html): this week's dinners and the grocery list.
 * Uses the same proxy address and access key as the wall app, saved on the phone.
 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const SETTINGS_KEY = 'wallcal.settings.v1';

  const loadSettings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { return {}; } };
  let settings = loadSettings();

  Food.Store.init(() => settings);
  Food.wireGroceries($('#np-groceries'));

  function render() {
    Food.renderWeekMeals($('#np-meals'));
    Food.renderGroceries($('#np-groceries'));
    $('#np-status').textContent = Food.Store.status === 'synced' ? '' : Food.Store.describe().replace('this device', 'this phone');
  }
  Food.Store.onChange(render);

  $('#np-meals').onclick = (e) => {
    const row = e.target.closest('[data-meal]');
    if (row) Food.MealEditor.open(row.dataset.meal);
  };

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
    Food.Store.sync();
  };

  // Sync more often while the page is open: handy at the store when someone at home adds things.
  const sync = () => Food.Store.sync().then(() => Food.tidy());
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') sync(); });
  setInterval(() => { if (document.visibilityState === 'visible') sync(); }, 15000);

  render();
  if (!settings.proxyUrl) showSetup(true);
  sync();
})();
