/*
 * photos-page.js — the phone page (photos.html): add photos to the wall's wallpaper slideshow, or delete them.
 * Uses the same proxy address and access key as the wall app, saved on the phone.
 */
(() => {
  'use strict';
  const $ = (s) => document.querySelector(s);
  const SETTINGS_KEY = 'wallcal.settings.v1';

  const loadSettings = () => { try { return JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}'); } catch (e) { return {}; } };
  let settings = loadSettings();
  Photos.Store.init(() => settings);

  /* ---------- The grid of thumbnails ---------- */

  const thumbs = new Map(); // id → temporary picture address
  let shown = '';

  function render() {
    const photos = Photos.list();
    const key = photos.map(p => p.id).join(',');
    $('#np-empty').classList.toggle('hidden', photos.length > 0);
    $('#np-status').textContent = Photos.Store.status === 'synced' ? '' : Photos.Store.describe().replace('this device', 'this phone');
    if (key === shown) return; // nothing new: don't redraw (avoids flicker)
    shown = key;

    // Free thumbnails of deleted photos.
    const ids = new Set(photos.map(p => p.id));
    for (const [id, url] of thumbs) if (!ids.has(id)) { URL.revokeObjectURL(url); thumbs.delete(id); }

    $('#np-photos').innerHTML = photos.map(p =>
      `<button class="np-photo" data-id="${p.id}" aria-label="Photo"${thumbs.has(p.id) ? ` style="background-image:url('${thumbs.get(p.id)}')"` : ''}></button>`).join('');
    loadThumbs(photos.filter(p => !thumbs.has(p.id)));
  }

  async function loadThumbs(list) {
    for (const p of list) {
      try {
        const url = await Photos.objectURL(p.id, true);
        thumbs.set(p.id, url);
        const el = document.querySelector(`.np-photo[data-id="${p.id}"]`);
        if (el) el.style.backgroundImage = `url('${url}')`;
      } catch (e) { /* not reachable right now; tries again next time the list changes */ }
    }
  }

  /* ---------- Adding ---------- */

  $('#np-add').onclick = () => {
    if (!settings.proxyUrl) { showSetup(true); return; }
    $('#np-file').click();
  };
  $('#np-file').onchange = async (e) => {
    const files = [...e.target.files];
    e.target.value = '';
    if (!files.length) return;
    const bar = $('#np-progress');
    bar.classList.remove('hidden');
    let added = 0;
    const problems = [];
    for (const [i, f] of files.entries()) {
      bar.textContent = `Adding photo ${i + 1} of ${files.length}…`;
      try { await Photos.add(f); added++; } catch (err) { problems.push(err.message); }
    }
    bar.textContent = problems.length
      ? `⚠️ Added ${added} of ${files.length}. ${problems[0]}`
      : `✅ Added ${added} photo${added === 1 ? '' : 's'}. They’ll appear on the wall within a minute.`;
    setTimeout(() => bar.classList.add('hidden'), problems.length ? 10000 : 5000);
  };

  /* ---------- Viewing and deleting ---------- */

  let viewing = null, viewUrl = '', armed = false;
  $('#np-photos').onclick = async (e) => {
    const el = e.target.closest('.np-photo');
    if (!el) return;
    viewing = el.dataset.id; armed = false;
    $('#np-view-delete').textContent = 'Delete';
    $('#np-view-img').src = thumbs.get(viewing) || '';
    $('#np-viewer').classList.remove('hidden');
    try {
      const id = viewing;
      const url = await Photos.objectURL(id);
      if (viewing !== id) { URL.revokeObjectURL(url); return; }
      viewUrl = url;
      $('#np-view-img').src = url;
    } catch (err) { /* keep showing the thumbnail */ }
  };
  function closeViewer() {
    $('#np-viewer').classList.add('hidden');
    $('#np-view-img').removeAttribute('src');
    if (viewUrl) URL.revokeObjectURL(viewUrl);
    viewUrl = ''; viewing = null;
  }
  $('#np-view-close').onclick = closeViewer;
  $('#np-view-delete').onclick = () => {
    if (!armed) { armed = true; $('#np-view-delete').textContent = 'Tap again to delete'; return; }
    Photos.Store.remove(viewing);
    closeViewer();
  };

  /* ---------- Connecting ---------- */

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
    shown = ''; // redraw, now that pictures can load
    Photos.Store.sync();
  };

  Photos.Store.onChange(render);
  document.addEventListener('visibilitychange', () => { if (document.visibilityState === 'visible') Photos.Store.sync(); });
  setInterval(() => { if (document.visibilityState === 'visible') Photos.Store.sync(); }, 30000);

  render();
  if (!settings.proxyUrl) showSetup(true);
  Photos.Store.sync();
})();
