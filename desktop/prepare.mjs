// Copies the runtime pieces into src-tauri/runtime before a Tauri build.
// The desktop shell starts the bundled Node executable with the bundled server
// and serves the same public/ folder the browser version uses.

import { createHash } from 'node:crypto';
import { cp, mkdir, readdir, readFile, rm, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const desktopDir = path.dirname(fileURLToPath(import.meta.url));
const appRoot = path.resolve(desktopDir, '..');
const runtimeDir = path.join(desktopDir, 'src-tauri', 'runtime');
const runtimeAppDir = path.join(runtimeDir, 'beast');
const nodePath = process.env.BEAST_NODE_PATH || process.execPath;

async function sourceFingerprint(rootDir) {
  const files = ['server.js', 'discovery.js', 'package.json', 'public/index.html'];
  const publicDir = path.join(rootDir, 'public');
  for (const name of (await readdir(publicDir)).filter((entry) => entry.endsWith('.css')).sort()) {
    files.push(`public/${name}`);
  }
  for (const name of (await readdir(path.join(publicDir, 'js'))).filter((entry) => entry.endsWith('.js')).sort()) {
    files.push(`public/js/${name}`);
  }
  const hash = createHash('sha256');
  for (const relative of files) {
    hash.update(relative);
    hash.update('\0');
    hash.update(await readFile(path.join(rootDir, ...relative.split('/'))));
    hash.update('\0');
  }
  return hash.digest('hex');
}

async function main() {
  await rm(runtimeDir, { recursive: true, force: true });
  await mkdir(runtimeAppDir, { recursive: true });
  await cp(path.join(appRoot, 'server.js'), path.join(runtimeAppDir, 'server.js'));
  await cp(path.join(appRoot, 'discovery.js'), path.join(runtimeAppDir, 'discovery.js'));
  await cp(path.join(appRoot, 'package.json'), path.join(runtimeAppDir, 'package.json'));
  await cp(path.join(appRoot, 'device-scan.ps1'), path.join(runtimeAppDir, 'device-scan.ps1'));
  await cp(path.join(appRoot, 'USER_CHANGELOG.md'), path.join(runtimeAppDir, 'USER_CHANGELOG.md'));
  await cp(path.join(appRoot, 'public'), path.join(runtimeAppDir, 'public'), { recursive: true });
  const sourceHash = await sourceFingerprint(runtimeAppDir);
  await writeFile(
    path.join(runtimeAppDir, 'build-info.json'),
    `${JSON.stringify({ builtAt: new Date().toISOString(), sourceHash }, null, 2)}\n`,
    'utf8'
  );
  await cp(nodePath, path.join(runtimeDir, 'node.exe'));
  console.log(`Prepared desktop runtime from ${path.basename(nodePath)} (${process.version}) at ${path.relative(appRoot, runtimeDir)}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
