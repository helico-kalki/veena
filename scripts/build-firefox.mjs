// Builds the Firefox add-on folder and an uploadable ZIP package.
import path from 'node:path';
import { copyExtensionRuntime, packageJson, root } from './browser-extension.mjs';
import { zipDirectory } from './zip.mjs';

const appDir = path.join(root, 'apps', 'firefox');
const outDir = path.join(appDir, 'extension');
const zipPath = path.join(appDir, 'dist', `veena-firefox-${packageJson.version}.zip`);

copyExtensionRuntime(outDir, path.join(appDir, 'manifest.json'));
zipDirectory(outDir, zipPath);

console.log(`Firefox extension folder: ${path.relative(root, outDir)}`);
console.log(`Firefox package: ${path.relative(root, zipPath)}`);
