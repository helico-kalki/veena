const { contextBridge, ipcRenderer } = require('electron');

const api = {
  platform: process.platform,
  getServerInfo: () => ipcRenderer.invoke('veena:server-info'),
  testServer: (url) => ipcRenderer.invoke('veena:server-test', url),
  saveServerConfig: (config) => ipcRenderer.invoke('veena:server-save', config || {}),
  menu: (action) => ipcRenderer.invoke('veena:menu', action),
  window: {
    minimize: () => ipcRenderer.send('veena:window', 'minimize'),
    toggleMaximize: () => ipcRenderer.send('veena:window', 'toggle-maximize'),
    close: () => ipcRenderer.send('veena:window', 'close'),
    isMaximized: () => ipcRenderer.invoke('veena:window-is-maximized'),
    onMaximized: (callback) => {
      const listener = (_event, value) => {
        try {
          callback(Boolean(value));
        } catch {
          // ignore
        }
      };
      ipcRenderer.on('veena:maximized', listener);
      return () => ipcRenderer.removeListener('veena:maximized', listener);
    },
  },
};

contextBridge.exposeInMainWorld('VeenaDesktop', api);

const isMac =
  typeof process !== 'undefined' && process.platform
    ? process.platform === 'darwin'
    : /Mac/i.test(navigator.platform || '');

const TITLEBAR_CSS = `
html.veena-desktop { --veena-tb-h: 38px; }
html.veena-desktop body { margin-top: var(--veena-tb-h) !important; height: calc(100dvh - var(--veena-tb-h)) !important; }
html.veena-desktop .app { height: calc(100dvh - var(--veena-tb-h)) !important; }
@media (min-width: 1181px) {
  html.veena-desktop .sidebar, html.veena-desktop .queue-panel { height: calc(100dvh - var(--veena-tb-h)) !important; }
}
html.veena-desktop body.has-player-bar .app,
html.veena-desktop body.has-player-bar .sidebar,
html.veena-desktop body.has-player-bar .main,
html.veena-desktop body.has-player-bar .queue-panel { height: calc(100dvh - var(--veena-tb-h) - 64px) !important; }
@media (max-width: 1180px) {
  html.veena-desktop .sidebar, html.veena-desktop .main, html.veena-desktop .queue-panel { height: auto !important; }
  html.veena-desktop body.has-player-bar .sidebar,
  html.veena-desktop body.has-player-bar .main,
  html.veena-desktop body.has-player-bar .queue-panel { height: auto !important; }
}
#veena-titlebar {
  position: fixed; top: 0; left: 0; right: 0; height: 38px; z-index: 99999;
  display: flex; align-items: center; justify-content: space-between;
  background: linear-gradient(180deg, #0f0c1c 0%, #0a0812 100%);
  border-bottom: 1px solid rgba(255, 255, 255, 0.08);
  color: #f5f3ff; font-family: "Geist", "Segoe UI", system-ui, sans-serif;
  -webkit-app-region: drag; user-select: none;
}
html.veena-desktop.is-mac #veena-titlebar { padding-left: 78px; }
.veena-tb-left { display: flex; align-items: center; gap: 8px; padding-left: 12px; min-width: 0; }
.veena-tb-title { font-size: 12.5px; font-weight: 680; letter-spacing: 0.01em; color: #f5f3ff; white-space: nowrap; }
.veena-tb-menu-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 24px; height: 24px;
  padding: 0; border: none; border-radius: 7px; background: transparent; color: #a9a2c9; cursor: pointer;
  -webkit-app-region: no-drag;
}
.veena-tb-menu-btn:hover { background: rgba(255, 255, 255, 0.09); color: #fff; }
.veena-tb-menu-btn .ico { width: 13px; height: 13px; }
.veena-tb-right { display: flex; align-items: stretch; height: 100%; -webkit-app-region: no-drag; }
.veena-tb-btn {
  display: inline-flex; align-items: center; justify-content: center; width: 46px; height: 100%;
  padding: 0; border: none; background: transparent; color: #c9c2e3; cursor: pointer;
  -webkit-app-region: no-drag; transition: background 0.12s ease, color 0.12s ease;
}
.veena-tb-btn:hover { background: rgba(255, 255, 255, 0.09); color: #fff; }
.veena-tb-btn.close:hover { background: #e81123; color: #fff; }
.veena-tb-btn svg { width: 11px; height: 11px; display: block; }
.veena-tb-menu-list {
  position: fixed; top: 40px; left: 56px; z-index: 100000; min-width: 196px; padding: 6px;
  display: flex; flex-direction: column; gap: 2px;
  border-radius: 13px; border: 1px solid rgba(255, 255, 255, 0.15);
  background: linear-gradient(165deg, #241b3d 0%, #171226 62%, #110d1f 100%);
  box-shadow: 0 18px 44px rgba(0, 0, 0, 0.6), inset 0 1px 0 rgba(255, 255, 255, 0.08);
  font-family: "Geist", "Segoe UI", system-ui, sans-serif; -webkit-app-region: no-drag;
}
.veena-tb-menu-list[hidden] { display: none; }
.veena-tb-menu-item {
  display: flex; align-items: center; width: 100%; padding: 8px 10px; border: none; border-radius: 9px;
  background: transparent; color: #f5f3ff; font-family: inherit; font-size: 12.5px; font-weight: 600;
  text-align: left; cursor: pointer;
}
.veena-tb-menu-item:hover { background: linear-gradient(90deg, rgba(255, 61, 139, 0.2), rgba(123, 92, 255, 0.12)); }
.veena-tb-menu-sep { height: 1px; margin: 4px 6px; background: rgba(255, 255, 255, 0.08); }
`;

function mountTitlebar() {
  if (location.protocol === 'about:' || window.name === 'veena-youtube-pip') return;
  if (!document.body || document.getElementById('veena-titlebar')) return;
  const style = document.createElement('style');
  style.id = 'veena-titlebar-style';
  style.textContent = TITLEBAR_CSS;
  (document.head || document.documentElement).appendChild(style);
  document.documentElement.classList.add('veena-desktop');
  if (isMac) document.documentElement.classList.add('is-mac');

  const bar = document.createElement('div');
  bar.id = 'veena-titlebar';
  bar.innerHTML = `
    <div class="veena-tb-left">
      <span class="veena-tb-title">Veena</span>
      <button class="veena-tb-menu-btn" id="veena-tb-menu" type="button" title="Menu" aria-label="Menu" aria-haspopup="menu" aria-expanded="false">
        <svg class="ico" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="6 9 12 15 18 9"/></svg>
      </button>
    </div>
    ${
      isMac
        ? ''
        : `<div class="veena-tb-right">
      <button class="veena-tb-btn" data-window-action="minimize" type="button" title="Minimize" aria-label="Minimize">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><line x1="1.5" y1="6" x2="10.5" y2="6"/></svg>
      </button>
      <button class="veena-tb-btn" data-window-action="maximize" type="button" title="Maximize" aria-label="Maximize">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.8" y="1.8" width="8.4" height="8.4" rx="0.6"/></svg>
      </button>
      <button class="veena-tb-btn close" data-window-action="close" type="button" title="Close" aria-label="Close">
        <svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.3" stroke-linecap="round" aria-hidden="true"><path d="M2 2l8 8M10 2l-8 8"/></svg>
      </button>
    </div>`
    }
  `;
  document.body.appendChild(bar);

  const menu = document.createElement('div');
  menu.className = 'veena-tb-menu-list';
  menu.id = 'veena-tb-menu-list';
  menu.setAttribute('role', 'menu');
  menu.hidden = true;
  menu.innerHTML = `
    <button class="veena-tb-menu-item" data-menu-action="open-browser" type="button">Open in Browser</button>
    <button class="veena-tb-menu-item" data-menu-action="open-data" type="button">Open Data Folder</button>
    <div class="veena-tb-menu-sep"></div>
    <button class="veena-tb-menu-item" data-menu-action="reload" type="button">Reload</button>
    <button class="veena-tb-menu-item" data-menu-action="devtools" type="button">Developer Tools</button>
    <div class="veena-tb-menu-sep"></div>
    <button class="veena-tb-menu-item" data-menu-action="quit" type="button">Quit Veena</button>
  `;
  document.body.appendChild(menu);

  const menuBtn = bar.querySelector('#veena-tb-menu');
  const setMenuOpen = (open) => {
    menu.hidden = !open;
    menuBtn?.setAttribute('aria-expanded', open ? 'true' : 'false');
  };
  menuBtn?.addEventListener('click', (ev) => {
    ev.stopPropagation();
    setMenuOpen(menu.hidden);
  });
  menu.addEventListener('click', (ev) => {
    const item = ev.target.closest?.('[data-menu-action]');
    if (!item) return;
    setMenuOpen(false);
    api.menu(item.dataset.menuAction).catch(() => {});
  });
  document.addEventListener('click', (ev) => {
    if (menu.hidden) return;
    if (ev.target.closest?.('#veena-tb-menu-list') || ev.target.closest?.('#veena-tb-menu')) return;
    setMenuOpen(false);
  });
  document.addEventListener('keydown', (ev) => {
    if (ev.key === 'Escape' && !menu.hidden) setMenuOpen(false);
  });

  for (const btn of bar.querySelectorAll('[data-window-action]')) {
    btn.addEventListener('click', () => {
      const action = btn.dataset.windowAction;
      if (action === 'minimize') api.window.minimize();
      else if (action === 'maximize') api.window.toggleMaximize();
      else if (action === 'close') api.window.close();
    });
  }

  const maxBtn = bar.querySelector('[data-window-action="maximize"]');
  const syncMaximized = (value) => {
    if (!maxBtn) return;
    maxBtn.title = value ? 'Restore' : 'Maximize';
    maxBtn.setAttribute('aria-label', value ? 'Restore' : 'Maximize');
    maxBtn.innerHTML = value
      ? '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.1" aria-hidden="true"><rect x="1.6" y="3.4" width="7" height="7" rx="0.5"/><path d="M3.6 3.4V1.8h6.6v6.6H8.6"/></svg>'
      : '<svg viewBox="0 0 12 12" fill="none" stroke="currentColor" stroke-width="1.2" aria-hidden="true"><rect x="1.8" y="1.8" width="8.4" height="8.4" rx="0.6"/></svg>';
  };
  api.window.onMaximized(syncMaximized);
  api.window
    .isMaximized()
    .then(syncMaximized)
    .catch(() => {});
}

if (document.readyState === 'loading') {
  document.addEventListener('DOMContentLoaded', mountTitlebar, { once: true });
} else {
  mountTitlebar();
}
