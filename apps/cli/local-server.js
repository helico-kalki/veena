// Starts a private Veena server for the CLI when no server is running.
// The CLI installer bundles the server, the Rust/WASM core and the website files.
import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const cliDir = path.dirname(fileURLToPath(import.meta.url));

// Repo layout: apps/cli/veena.js with the server at ../../
// Installed layout: veena.js next to server/, extension/ and web/.
export function findBundleRoot() {
  const candidates = [
    cliDir,
    path.resolve(cliDir, '..', '..'),
  ];
  for (const dir of candidates) {
    if (
      fs.existsSync(path.join(dir, 'server', 'server.mjs'))
      && fs.existsSync(path.join(dir, 'extension', 'core.wasm'))
      && fs.existsSync(path.join(dir, 'extension', 'core_glue.js'))
    ) {
      return dir;
    }
  }
  return null;
}

export function defaultDataDir() {
  if (process.env.VEENA_DATA_DIR) return path.resolve(process.env.VEENA_DATA_DIR);
  return path.join(os.homedir(), '.veena', 'data');
}

function startOnPort({ root, dir, port }) {
  return new Promise((resolve, reject) => {
    const serverPath = path.join(root, 'server', 'server.mjs');
    const child = spawn(process.execPath, [serverPath], {
      cwd: root,
      env: {
        ...process.env,
        VEENA_HOST: '127.0.0.1',
        VEENA_PORT: String(port),
        VEENA_DATA_DIR: dir,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
      windowsHide: true,
    });
    let output = '';
    let errors = '';
    let settled = false;
    const finish = (fn, value) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn(value);
    };
    const timer = setTimeout(() => {
      try {
        child.kill();
      } catch {
        // The process already stopped.
      }
      finish(reject, new Error('The local Veena server did not start in time.'));
    }, 30000);
    child.stdout.on('data', (chunk) => {
      output += chunk.toString();
      const match = output.match(/http:\/\/127\.0\.0\.1:\d+/);
      if (match) {
        finish(resolve, {
          url: match[0],
          dataDir: dir,
          child,
          stop() {
            try {
              if (!child.killed) child.kill();
            } catch {
              // The process already stopped.
            }
          },
          onExit(handler) {
            child.on('exit', handler);
          },
        });
      }
    });
    child.stderr.on('data', (chunk) => {
      errors += chunk.toString();
      if (errors.length > 4000) errors = errors.slice(-4000);
    });
    child.on('error', (err) => {
      finish(reject, new Error(`Cannot start the local Veena server: ${err?.message || err}`));
    });
    child.on('exit', (code) => {
      if (!settled) {
        const detail = errors.trim().split(/\r?\n/).filter(Boolean).slice(-2).join(' ');
        finish(reject, new Error(`The local Veena server stopped with code ${code}${detail ? `: ${detail}` : ''}.`));
      }
    });
  });
}

export async function startLocalServer({ dataDir } = {}) {
  const root = findBundleRoot();
  if (!root) {
    throw new Error('The bundled Veena server files were not found. Install Veena CLI again, or connect to a running server with --server.');
  }
  const dir = dataDir ? path.resolve(dataDir) : defaultDataDir();
  try {
    fs.mkdirSync(dir, { recursive: true });
  } catch (err) {
    throw new Error(`Cannot create the data folder ${dir}: ${err?.message || err}`);
  }
  // Prefer the normal local port. A stable origin lets the browser keep the
  // player tab open across CLI runs and remember audio permission. Fall back
  // to a random free port when the preferred port is taken.
  const preferredRaw = process.env.VEENA_CLI_PORT ?? '8787';
  const preferred = Number(preferredRaw);
  const candidates = Number.isInteger(preferred) && preferred >= 0 ? [preferred] : [];
  if (!candidates.includes(0)) candidates.push(0);
  let lastError = null;
  for (const port of candidates) {
    try {
      const local = await startOnPort({ root, dir, port });
      // Make sure the private server stops when the CLI exits.
      const cleanup = () => {
        try {
          if (!local.child.killed) local.child.kill();
        } catch {
          // Nothing to clean up.
        }
      };
      process.once('exit', cleanup);
      return local;
    } catch (err) {
      lastError = err;
    }
  }
  throw lastError || new Error('The local Veena server did not start.');
}
