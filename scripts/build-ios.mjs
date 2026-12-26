// Builds the iOS app for the simulator on macOS with XcodeGen and Xcode.
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const appDir = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'apps', 'ios');

if (process.platform !== 'darwin') {
  console.error('iOS builds need macOS with Xcode and XcodeGen.');
  console.error('Install XcodeGen with: brew install xcodegen');
  console.error('Then run: npm run app:ios:build');
  process.exit(1);
}

function run(command, args) {
  const result = spawnSync(command, args, { cwd: appDir, stdio: 'inherit' });
  if (result.error) {
    console.error(`Could not run ${command}: ${result.error.message}`);
    process.exit(1);
  }
  if (result.status !== 0) process.exit(result.status ?? 1);
}

const genProbe = spawnSync('xcodegen', ['--version'], { stdio: 'ignore' });
if (genProbe.status !== 0) {
  console.error('XcodeGen was not found. Install it with: brew install xcodegen');
  process.exit(1);
}

run('xcodegen', ['generate']);
run('xcodebuild', [
  '-project',
  'Veena.xcodeproj',
  '-scheme',
  'Veena',
  '-configuration',
  'Debug',
  '-sdk',
  'iphonesimulator',
  '-destination',
  'generic/platform=iOS Simulator',
  '-derivedDataPath',
  'build',
  'CODE_SIGNING_ALLOWED=NO',
  'build',
]);
console.log('Built apps/ios/build/Build/Products/Debug-iphonesimulator/Veena.app.');
