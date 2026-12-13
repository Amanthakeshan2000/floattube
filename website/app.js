'use strict';
// Keeps the download buttons on the newest GitHub release and shows the star count.
// Works without it too: the page ships with v1.3.0 links as a fallback.
(() => {
  const REPO = 'Amanthakeshan2000/floattube';
  const $$ = (sel) => document.querySelectorAll(sel);
  const mb = (bytes) => `${Math.round(bytes / 1048576)} MB`;
  const set = (sel, text) => $$(sel).forEach((el) => { el.textContent = text; });

  async function getJson(url) {
    const res = await fetch(url, { headers: { Accept: 'application/vnd.github+json' }, credentials: 'omit', cache: 'no-cache' });
    if (!res.ok) throw new Error(String(res.status));
    return res.json();
  }

  getJson(`https://api.github.com/repos/${REPO}/releases/latest`).then((release) => {
    const assets = release.assets || [];
    const setup = assets.find((a) => /^FloatTube-Setup-[\d.]+\.exe$/.test(a.name));
    const portable = assets.find((a) => /^FloatTube-Portable-[\d.]+\.exe$/.test(a.name));
    const safe = (u) => typeof u === 'string' && u.startsWith(`https://github.com/${REPO}/releases/download/`);
    if (setup && safe(setup.browser_download_url)) {
      ['dlHero', 'dlSetup'].forEach((id) => { const el = document.getElementById(id); if (el) el.href = setup.browser_download_url; });
      set('[data-setup-name]', setup.name);
      set('[data-setup-size]', mb(setup.size));
    }
    if (portable && safe(portable.browser_download_url)) {
      document.getElementById('dlPortable').href = portable.browser_download_url;
      set('[data-portable-name]', portable.name);
      set('[data-portable-size]', mb(portable.size));
    }
    if (/^v[\d.]+$/.test(release.tag_name || '')) set('[data-version]', release.tag_name);
  }).catch(() => { /* keep the built-in links */ });

  getJson(`https://api.github.com/repos/${REPO}`).then((repo) => {
    if (Number.isFinite(repo.stargazers_count) && repo.stargazers_count > 0) {
      const el = document.getElementById('stars');
      el.textContent = `★ ${repo.stargazers_count}`;
      el.hidden = false;
    }
  }).catch(() => {});

  $$('[data-copy]').forEach((btn) => btn.addEventListener('click', async () => {
    try {
      await navigator.clipboard.writeText(btn.getAttribute('data-copy'));
      btn.textContent = 'Copied ✓';
    } catch {
      btn.textContent = 'Select & copy';
    }
    setTimeout(() => { btn.textContent = 'Copy'; }, 1800);
  }));
})();
