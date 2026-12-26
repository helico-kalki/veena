// Veena desktop app: starts the local Veena website server and opens it in a
// native window. Works on Windows, Linux and macOS with the same code.
import { app, BrowserWindow, Menu, dialog, shell } from 'electron';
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
let quitting = false;

function startServer() {
  return new Promise((resolve, reject) => {
    const dataDir = process.env.VEENA_DATA_DIR || path.join(app.getPath('userData'), 'data');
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

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1380,
    height: 900,
    minWidth: 900,
    minHeight: 600,
    title: 'Veena',
    backgroundColor: '#0a0812',
    icon: fs.existsSync(iconPath) ? iconPath : undefined,
    autoHideMenuBar: false,
    webPreferences: {
      contextIsolation: true,
      sandbox: true,
      nodeIntegration: false,
    },
  });
  mainWindow.setMenuBarVisibility(true);
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    if (serverUrl && url.startsWith(serverUrl)) {
      mainWindow.loadURL(url);
    } else {
      shell.openExternal(url);
    }
    return { action: 'deny' };
  });
  mainWindow.webContents.on('will-navigate', (event, url) => {
    if (serverUrl && !url.startsWith(serverUrl)) {
      event.preventDefault();
      shell.openExternal(url);
    }
  });
  mainWindow.on('closed', () => {
    mainWindow = null;
  });
  mainWindow.loadURL(serverUrl);
}

function buildMenu() {
  const isMac = process.platform === 'darwin';
  const openItems = [
    {
      label: 'Open in Browser',
      click: () => {
        if (serverUrl) shell.openExternal(serverUrl);
      },
    },
    {
      label: 'Open Data Folder',
      click: () => {
        shell.openPath(path.join(app.getPath('userData'), 'data'));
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
      serverUrl = await startServer();
      console.log(`Veena desktop server: ${serverUrl}`);
      buildMenu();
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
