// Stages the Safari Web Extension. On macOS it also runs Apple's converter to
// create the Xcode project and app wrapper when Xcode command line tools exist.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { copyExtensionRuntime, packageJson, root } from './browser-extension.mjs';
import { zipDirectory } from './zip.mjs';

const appDir = path.join(root, 'apps', 'safari');
const outDir = path.join(appDir, 'build', 'VeenaExtension');
const zipPath = path.join(appDir, 'dist', `veena-safari-extension-${packageJson.version}.zip`);

copyExtensionRuntime(outDir, path.join(appDir, 'manifest.json'));
zipDirectory(outDir, zipPath);

console.log(`Safari extension folder: ${path.relative(root, outDir)}`);
console.log(`Safari package: ${path.relative(root, zipPath)}`);

if (process.platform === 'darwin') {
  const projectDir = path.join(appDir, 'Veena');
  const xcodeproj = path.join(projectDir, 'Veena.xcodeproj');
  const hasXcrun = spawnSync('xcrun', ['--find', 'safari-web-extension-converter'], { stdio: 'ignore' }).status === 0;
  if (!hasXcrun) {
    console.log('Xcode command line tools were not found. The staged extension is ready for safari-web-extension-converter.');
  } else if (fs.existsSync(xcodeproj)) {
    console.log(`Xcode project already exists: ${path.relative(root, xcodeproj)}`);
  } else {
    const args = [
      'safari-web-extension-converter',
      outDir,
      '--project-location',
      appDir,
      '--app-name',
      'Veena',
      '--bundle-identifier',
      'app.veena.safari',
      '--swift',
      '--no-open',
    ];
    console.log(`Running: xcrun ${args.join(' ')}`);
    const result = spawnSync('xcrun', args, { cwd: root, stdio: 'inherit' });
    if (result.status !== 0) {
      console.error('Safari converter failed. You can run the command above by hand.');
      process.exit(result.status ?? 1);
    }
    console.log('Safari Xcode project created in apps/safari/Veena/.');
  }
} else {
  console.log('Safari Xcode packaging needs macOS and Xcode. The staged extension and ZIP are ready to copy to a Mac.');
}
