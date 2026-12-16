// Copies the runtime pieces into src-tauri/runtime before a Tauri build.
// The desktop shell starts the bundled Node executable with the bundled server
// and serves the same public/ folder the browser version uses.

import { cp, mkdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(desktopDir, '..');
const runtimeDir = path.join(desktopDir, 'src-tauri', 'runtime');
const nodePath = process.env.BEAST_NODE_PATH || process.execPath;

async function main() {
  await rm(runtimeDir, { recursive: true, force: true });
  await mkdir(path.join(runtimeDir, 'beast'), { recursive: true });
  await cp(path.join(appRoot, 'server.js'), path.join(runtimeDir, 'beast', 'server.js'));
  await cp(path.join(appRoot, 'discovery.js'), path.join(runtimeDir, 'beast', 'discovery.js'));
  await cp(path.join(appRoot, 'package.json'), path.join(runtimeDir, 'beast', 'package.json'));
  await cp(path.join(appRoot, 'public'), path.join(runtimeDir, 'beast', 'public'), { recursive: true });
  await cp(nodePath, path.join(runtimeDir, 'node.exe'));
  console.log(`Prepared desktop runtime from ${path.basename(nodePath)} (${process.version}) at ${path.relative(appRoot, runtimeDir)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
