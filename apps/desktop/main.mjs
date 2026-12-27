// Veena desktop app: starts the local Veena website server and opens it in a
// native window. Works on Windows, Linux and macOS with the same code.
import { app, BrowserWindow, Menu, dialog, shell, ipcMain } from 'electron';
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

if (process.platform === 'darwin') app.setName('Veena');

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const repoRoot = path.resolve(__dirname, '..', '..');
const packaged = app.isPackaged;
const serverPath = packaged
  ? path.join(process.resourcesPath, 'server', 'server.mjs')
  : path.join(repoRoot, 'server', 'server.mjs');
const serverRoot = path.dirname(path.dirname(serverPath));
const iconPath = path.join(serverRoot, 'extension', 'icons', 'icon128.png');

let mainWindow = null;
let serverProcess = null;
let serverUrl = '';
let dataDir = '';
let serverConfig = { mode: 'local', url: '', servers: [] };
let quitting = false;
let fallbackingToLocal = false;

function normalizeServerUrl(value) {
  let url = String(value || '').trim();
  if (!url) return '';
  if (!/^https?:\/\//i.test(url)) {
    const local = /^(localhost|127\.|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.|\[::1\])/i.test(url);
    url = `${local ? 'http' : 'https'}://${url}`;
  }
  try {
    const parsed = new URL(url);
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') return '';
    if (!parsed.hostname) return '';
  } catch {
    return '';
  }
  return url.replace(/\/+$/, '');
}

function normalizeServerConfig(raw) {
  const cfg = raw && typeof raw === 'object' ? raw : {};
  const url = normalizeServerUrl(cfg.url);
  const servers = Array.isArray(cfg.servers) ? cfg.servers.map(normalizeServerUrl).filter(Boolean) : [];
  return {
    mode: cfg.mode === 'server' && url ? 'server' : 'local',
    url,
    servers: [...new Set(servers)].slice(0, 8),
  };
}

function configPath() {
  return path.join(app.getPath('userData'), 'server.json');
}

function loadServerConfig() {
  try {
    serverConfig = normalizeServerConfig(JSON.parse(fs.readFileSync(configPath(), 'utf8')));
  } catch {
    serverConfig = { mode: 'local', url: '', servers: [] };
  }
}

function saveServerConfig() {
  try {
    fs.mkdirSync(path.dirname(configPath()), { recursive: true });
    fs.writeFileSync(configPath(), JSON.stringify(serverConfig, null, 2));
  } catch (err) {
    console.error('[veena desktop] could not save server settings:', err?.message || err);
  }
}

function currentBaseUrl() {
  if (serverConfig.mode === 'server' && serverConfig.url) return serverConfig.url;
  return serverUrl;
}

function serverInfo() {
  const remote = serverConfig.mode === 'server';
  return {
    platform: 'desktop',
    canChange: true,
    localAvailable: true,
    enabled: remote,
    url: serverConfig.url || '',
    localUrl: serverUrl,
    servers: serverConfig.servers || [],
  };
}

async function testRemoteServer(rawUrl) {
  const url = normalizeServerUrl(rawUrl);
  if (!url) throw new Error('Enter a valid server URL, for example https://veena.example.ts.net.');
  let res;
  try {
    res = await fetch(`${url}/api/health`, {
      headers: { Accept: 'application/json' },
      cache: 'no-store',
      signal: AbortSignal.timeout(8000),
    });
  } catch (err) {
    const timedOut = err?.name === 'TimeoutError' || err?.name === 'AbortError';
    throw new Error(
      timedOut
        ? `The Veena server at ${url} did not answer in time.`
        : `Could not reach the Veena server at ${url}. Check the address and that the server is running.`
    );
  }
  let payload = null;
  try {
    payload = await res.json();
  } catch {
    payload = null;
  }
  if (!res.ok || !payload?.ok || payload?.app !== 'veena') {
    throw new Error('That address does not answer as a Veena server.');
  }
  return { ok: true, url };
}

function startServer() {
  return new Promise((resolve, reject) => {
    dataDir = process.env.VEENA_DATA_DIR || path.join(app.getPath('userData'), 'data');
    fs.mkdirSync(dataDir, { recursive: true });
    serverProcess = spawn(process.execPath, [serverPath], {
      cwd: serverRoot,
      env: {
        ...process.env,
        ELECTRON_RUN_AS_NODE: '1',
        VEENA_HOST: '127.0.0.1',
        VEENA_PORT: '0',
        VEENA_DATA_DIR: dataDir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    const timer = setTimeout(() => {
      reject(new Error('The Veena server did not start in time.'));
    }, 15000);
    const onData = (chunk) => {
      output += chunk.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        clearTimeout(timer);
        resolve(match[0]);
      }
    };
    serverProcess.stdout.on('data', onData);
    serverProcess.stderr.on('data', (chunk) => {
      console.error('[veena server]', chunk.toString().trim());
    });
    serverProcess.on('error', (err) => {
      clearTimeout(timer);
      reject(err);
    });
    serverProcess.on('exit', (code) => {
      if (!serverUrl && !quitting) {
        clearTimeout(timer);
        reject(new Error(`The Veena server stopped with code ${code}.`));
      }
    });
  });
}

function isAppUrl(url) {
  if (!url) return true;
  if (url.startsWith('about:') || url.startsWith('blob:') || url.startsWith('data:')) return true;
  const base = currentBaseUrl();
  if (!base) return false;
  return url === base || url.startsWith(`${base}/`) || url.startsWith(`${base}?`) || url.startsWith(`${base}#`);
}

function loadCurrentServer() {
  if (!mainWindow) return;
  fallbackingToLocal = false;
  const target = currentBaseUrl();
  if (!target) return;
  mainWindow.loadURL(target).catch(() => {});
}

function createWindow() {
  const isMac = process.platform === 'darwin';
  const options = {
    width: 1380,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Veena',
    backgroundColor: '#0a0812',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
      preload: path.join(__dirname, 'preload.cjs'),
    },
  };
  if (isMac) {
    options.titleBarStyle = 'hiddenInset';
    options.trafficLightPosition = { x: 14, y: 11 };
  } else {
    options.frame = false;
  }
  mainWindow = new BrowserWindow(options);
  if (!isMac) mainWindow.setMenuBarVisibility(false);
  const pipWindows = new Set();
  mainWindow.webContents.setWindowOpenHandler(({ url, frameName }) => {
    if (frameName === 'veena-youtube-pip' && (!url || url === 'about:blank')) {
      return {
        action: 'allow',
        overrideBrowserWindowOptions: {
          width: 480,
          height: 270,
          minWidth: 240,
          minHeight: 135,
          alwaysOnTop: true,
          autoHideMenuBar: true,
          backgroundColor: '#000000',
          title: 'Veena — Picture-in-picture',
          webPreferences: {
            contextIsolation: true,
            sandbox: true,
            nodeIntegration: false,
          },
        },
      };
    }
    if (isAppUrl(url)) {
      mainWindow.loadURL(url);
    } else {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('did-create-window', (childWindow, details) => {
    if (details?.frameName !== 'veena-youtube-pip') return;
    pipWindows.add(childWindow);
    childWindow.on('closed', () => pipWindows.delete(childWindow));
    try {
      childWindow.setAlwaysOnTop(true, 'floating');
      childWindow.setMenuBarVisibility(false);
    } catch {
      // Window options already set always-on-top.
    }
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (!isAppUrl(url)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
  mainWindow.webContents.on('did-finish-load', () => {
    fallbackingToLocal = false;
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('veena:maximized', mainWindow.isMaximized());
    }
  });
  mainWindow.webContents.on('did-fail-load', (_event, errorCode, _desc, failedUrl, isMainFrame) => {
    if (!isMainFrame || errorCode === -3 || !mainWindow || mainWindow.isDestroyed()) return;
    if (serverConfig.mode !== 'server' || fallbackingToLocal) return;
    const remote = serverConfig.url;
    if (!remote || !String(failedUrl || '').startsWith(remote)) return;
    fallbackingToLocal = true;
    serverConfig = { ...serverConfig, mode: 'local', url: remote, servers: serverConfig.servers || [] };
    saveServerConfig();
    const fallback = `${serverUrl}/?serverError=${encodeURIComponent(remote)}`;
    mainWindow.loadURL(fallback).catch(() => {});
  });
  mainWindow.on('maximize', () => mainWindow?.webContents.send('veena:maximized', true));
  mainWindow.on('unmaximize', () => mainWindow?.webContents.send('veena:maximized', false));
  mainWindow.on('closed', () => {
    for (const win of pipWindows) {
      try {
        if (!win.isDestroyed()) win.close();
      } catch {
        // The window already closed.
      }
    }
    pipWindows.clear();
    mainWindow = null;
  });
  loadCurrentServer();
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const openItems = [
    {
      label: 'Open in Browser',
      click: () => {
        const base = currentBaseUrl();
        if (base) shell.openExternal(base);
      },
    },
    {
      label: 'Open Data Folder',
      click: () => {
        shell.openPath(dataDir || path.join(app.getPath('userData'), 'data'));
      },
    },
  ];
  const appMenu = isMac
    ? {
        label: app.name,
        submenu: [
          { role: 'about', label: 'About Veena' },
          { type: 'separator' },
          ...openItems,
          { type: 'separator' },
          { role: 'hide', label: 'Hide Veena' },
          { role: 'hideOthers' },
          { role: 'unhide' },
          { type: 'separator' },
          { role: 'quit', label: 'Quit Veena' },
        ],
      }
    : {
        label: 'Veena',
        submenu: [...openItems, { type: 'separator' }, { role: 'quit', label: 'Quit Veena' }],
      };
  const template = [appMenu];
  if (isMac) {
    template.push({
      label: 'Edit',
      submenu: [
        { role: 'undo' },
        { role: 'redo' },
        { type: 'separator' },
        { role: 'cut' },
        { role: 'copy' },
        { role: 'paste' },
        { role: 'selectAll' },
      ],
    });
  }
  template.push({
    label: 'View',
    submenu: [
      { role: 'reload' },
      { role: 'forceReload' },
      { role: 'toggleDevTools' },
      { type: 'separator' },
      { role: 'resetZoom' },
      { role: 'zoomIn' },
      { role: 'zoomOut' },
      { type: 'separator' },
      { role: 'togglefullscreen' },
    ],
  });
  if (isMac) {
    template.push({
      label: 'Window',
      submenu: [{ role: 'minimize' }, { role: 'zoom' }, { type: 'separator' }, { role: 'front' }],
    });
  }
  Menu.setApplicationMenu(Menu.buildFromTemplate(template));
}

function registerIpc() {
  ipcMain.on('veena:window', (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (!win) return;
    if (action === 'minimize') win.minimize();
    else if (action === 'toggle-maximize') {
      if (win.isMaximized()) win.unmaximize();
      else win.maximize();
    } else if (action === 'close') win.close();
  });

  ipcMain.handle('veena:window-is-maximized', (event) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    return Boolean(win?.isMaximized());
  });

  ipcMain.handle('veena:server-info', () => serverInfo());

  ipcMain.handle('veena:server-test', async (_event, url) => {
    try {
      return await testRemoteServer(url);
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not connect to the server.' };
    }
  });

  ipcMain.handle('veena:server-save', async (_event, config = {}) => {
    try {
      if (config?.enabled) {
        const tested = await testRemoteServer(config.url);
        const clean = tested.url;
        const servers = [...new Set([clean, ...(serverConfig.servers || [])].filter(Boolean))].slice(0, 8);
        serverConfig = { mode: 'server', url: clean, servers };
      } else {
        const clean = normalizeServerUrl(config?.url) || serverConfig.url;
        const servers = [...new Set([clean, ...(serverConfig.servers || [])].filter(Boolean))].slice(0, 8);
        serverConfig = { mode: 'local', url: clean, servers };
      }
      saveServerConfig();
      loadCurrentServer();
      return {
        ok: true,
        enabled: serverConfig.mode === 'server',
        url: serverConfig.mode === 'server' ? serverConfig.url : serverConfig.url || '',
        localUrl: serverUrl,
        servers: serverConfig.servers,
      };
    } catch (err) {
      return { ok: false, error: err?.message || 'Could not save server settings.' };
    }
  });

  ipcMain.handle('veena:menu', async (event, action) => {
    const win = BrowserWindow.fromWebContents(event.sender);
    if (action === 'open-browser') {
      const base = currentBaseUrl();
      if (base) shell.openExternal(base);
    } else if (action === 'open-data') {
      shell.openPath(dataDir || path.join(app.getPath('userData'), 'data'));
    } else if (action === 'reload') {
      win?.webContents.reload();
    } else if (action === 'devtools') {
      win?.webContents.toggleDevTools();
    } else if (action === 'quit') {
      app.quit();
    }
    return { ok: true };
  });
}

function stopServer() {
  if (!serverProcess || serverProcess.killed) return;
  try {
    serverProcess.kill();
  } catch {
    // ignore
  }
  serverProcess = null;
}

const gotLock = app.requestSingleInstanceLock();
if (!gotLock) {
  app.quit();
} else {
  app.on('second-instance', () => {
    if (!mainWindow) return;
    if (mainWindow.isMinimized()) mainWindow.restore();
    mainWindow.focus();
  });

  app.whenReady().then(async () => {
    try {
      loadServerConfig();
      serverUrl = await startServer();
      console.log(`Veena desktop server: ${serverUrl}`);
      registerIpc();
      if (process.platform === 'darwin') buildMenu();
      else Menu.setApplicationMenu(null);
      createWindow();
      if (process.env.VEENA_APP_SMOKE_TEST === '1') {
        const health = await fetch(`${serverUrl}/api/health`).then((r) => r.json());
        console.log(`Veena desktop health: ${JSON.stringify(health)}`);
        setTimeout(() => app.quit(), 300);
      }
    } catch (err) {
      dialog.showErrorBox('Veena could not start', err?.message || String(err));
      app.quit();
    }
  });

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0 && serverUrl) createWindow();
  });

  app.on('before-quit', () => {
    quitting = true;
    stopServer();
  });

  app.on('window-all-closed', () => {
    if (process.platform !== 'darwin') app.quit();
  });
}
