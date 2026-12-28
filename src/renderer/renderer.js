'use strict';

/**
 * Toolbar UI. Holds no business logic — it renders the state snapshot pushed
 * by the main process and forwards clicks as whitelisted commands.
 */
(() => {
  const api = window.floattube;
  const $ = (id) => document.getElementById(id);

  const app = $('app');
  const el = {
    back: $('btn-back'),
    forward: $('btn-forward'),
    reload: $('btn-reload'),
    home: $('btn-home'),
    pin: $('btn-pin'),
    menu: $('btn-menu'),
    min: $('btn-min'),
    close: $('btn-close'),
    opacity: $('opacity'),
    title: $('title'),
    viewport: $('viewport'),
    error: $('error'),
    errorDetail: $('error-detail'),
    retry: $('btn-retry'),
  };

  let draggingSlider = false;

  // ------------------------------------------------------------------ Render

  function render(state) {
    const { settings, nav } = state;

    el.back.disabled = !nav.canGoBack;
    el.forward.disabled = !nav.canGoForward;

    el.pin.setAttribute('aria-pressed', String(settings.alwaysOnTop));
    el.pin.title = settings.alwaysOnTop ? 'Unpin from top (Ctrl+Shift+T)' : 'Keep on top (Ctrl+Shift+T)';

    if (!draggingSlider) setSlider(settings.opacity);

    const title = nav.title || 'FloatTube';
    if (el.title.textContent !== title) {
      el.title.textContent = title;
      el.title.title = title;
      document.title = nav.title ? `${nav.title} · FloatTube` : 'FloatTube';
    }

    app.classList.toggle('is-loading', !!nav.loading && !nav.error);
    app.classList.toggle('autohide', settings.autoHideToolbar && !state.toolbarDocked);
    app.classList.toggle('fullscreen', !!state.fullscreen);
    if (!settings.autoHideToolbar) app.classList.remove('revealed');

    if (nav.error) {
      el.errorDetail.textContent = describeError(nav.error);
      el.error.hidden = false;
      // Make sure the toolbar is reachable while the error is shown.
      if (settings.autoHideToolbar) app.classList.add('revealed');
    } else {
      el.error.hidden = true;
    }
  }

  function setSlider(value) {
    el.opacity.value = String(value);
    const min = Number(el.opacity.min);
    const max = Number(el.opacity.max);
    el.opacity.style.setProperty('--fill', `${((value - min) / (max - min)) * 100}%`);
    el.opacity.setAttribute('aria-valuetext', `${Math.round(value * 100)}%`);
  }

  function describeError(err) {
    if (err.code === 'crashed') return 'The player stopped responding. Try reloading.';
    const offline = [-21, -105, -106, -109, -118, -137, -130].includes(err.code);
    if (offline || !navigator.onLine) return 'Check your internet connection and try again.';
    return `${err.description || 'Unknown error'} (${err.code})`;
  }

  // ------------------------------------------------------------------ Player

  function createPlayer(src) {
    const webview = document.createElement('webview');
    webview.id = 'player';
    webview.setAttribute('partition', 'persist:youtube');
    webview.setAttribute('allowpopups', '');
    webview.setAttribute('src', src);
    // Give keyboard focus to YouTube once it's ready, so k/j/l/space work immediately.
    webview.addEventListener('dom-ready', () => webview.focus(), { once: true });
    el.viewport.prepend(webview);
    return webview;
  }

  // ------------------------------------------------------------------ Events

  const send = (name, arg) => api.command(name, arg);

  el.back.addEventListener('click', () => send('back'));
  el.forward.addEventListener('click', () => send('forward'));
  el.reload.addEventListener('click', () => send('reload'));
  el.home.addEventListener('click', () => send('home'));
  el.pin.addEventListener('click', () => send('toggle-pin'));
  el.min.addEventListener('click', () => send('minimize'));
  el.close.addEventListener('click', () => send('close'));
  el.retry.addEventListener('click', () => send('reload'));

  el.menu.addEventListener('click', () => {
    const r = el.menu.getBoundingClientRect();
    send('open-menu', { x: r.left, y: r.bottom + 2 });
  });

  el.opacity.addEventListener('pointerdown', () => (draggingSlider = true));
  window.addEventListener('pointerup', () => (draggingSlider = false));
  el.opacity.addEventListener('input', () => {
    const value = Number(el.opacity.value);
    setSlider(value);
    send('set-opacity', value);
  });
  el.opacity.addEventListener(
    'wheel',
    (e) => {
      e.preventDefault();
      const step = Number(el.opacity.step);
      const next = Math.min(1, Math.max(0.3, Number(el.opacity.value) + (e.deltaY < 0 ? step : -step)));
      setSlider(next);
      send('set-opacity', Math.round(next * 100) / 100);
    },
    { passive: false },
  );

  // Toolbar buttons shouldn't keep focus (it would steal YouTube's keyboard shortcuts).
  document.querySelectorAll('.icon-btn').forEach((btn) => {
    btn.addEventListener('mouseup', () => {
      btn.blur();
      const webview = $('player');
      if (webview) webview.focus();
    });
  });

  api.onToolbarReveal((revealed) => app.classList.toggle('revealed', revealed));
  api.onState(render);

  // ------------------------------------------------------------------ Boot

  api.getState().then((state) => {
    render(state);
    if (state.toolbarRevealed) app.classList.add('revealed');
    createPlayer(state.initialUrl);
  });
})();
