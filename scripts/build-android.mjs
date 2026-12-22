import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const dir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'android');
const isWin = process.platform === 'win32';
const result = isWin
  ? spawnSync('cmd.exe', ['/c', 'gradlew.bat', 'assembleDebug', '--no-daemon'], { cwd: dir, stdio: 'inherit' })
  : spawnSync('./gradlew', ['assembleDebug', '--no-daemon'], { cwd: dir, stdio: 'inherit' });
process.exit(result.status ?? 1);
