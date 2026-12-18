// Copies the files that belong in the public source repository into a clean folder.
// Usage: node scripts/export-public.mjs <destination>
// The destination must be empty or not exist. Local data, review media, backups,
// build output, dependencies, and release binaries are never copied.

import { cp, mkdir, readdir, rm, stat } from 'node:fs/promises';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const destination = process.argv[2];
if (!destination) {
  console.error('Usage: node scripts/export-public.mjs <destination>');
  process.exit(1);
}
const target = path.resolve(destination);
if (target === root || root.startsWith(target + path.sep)) {
  console.error('Destination must be outside the project folder.');
  process.exit(1);
}

const include = [
  '.gitignore',
  'AGENTS.md',
  'README.md',
  'LICENSE',
  'NOTICE',
  'SECURITY.md',
  'CHANGELOG.md',
  'USER_CHANGELOG.md',
  'package.json',
  'server.js',
  'discovery.js',
  'device-scan.ps1',
  'public',
  'docs',
  'scripts',
  'desktop/README.md',
  'desktop/package.json',
  'desktop/package-lock.json',
  'desktop/prepare.mjs',
  'desktop/src-tauri/Cargo.toml',
  'desktop/src-tauri/Cargo.lock',
  'desktop/src-tauri/build.rs',
  'desktop/src-tauri/tauri.conf.json',
  'desktop/src-tauri/nsis',
  'desktop/src-tauri/src',
  'desktop/src-tauri/capabilities',
  'desktop/src-tauri/permissions',
  'desktop/src-tauri/icons',
];

const forbidden = [
  'data',
  'review',
  'node_modules',
  'desktop/node_modules',
  'desktop/dist',
  'desktop/src-tauri/target',
  'desktop/src-tauri/runtime',
  'desktop/src-tauri/gen',
  'desktop/src-tauri/frontend',
];

async function exists(file) {
  try {
    await stat(file);
    return true;
  } catch {
    return false;
  }
}

async function main() {
  if (await exists(target)) {
    const entries = await readdir(target);
    if (entries.length > 0) {
      console.error(`Destination is not empty: ${target}`);
      process.exit(1);
    }
  } else {
    await mkdir(target, { recursive: true });
  }
  for (const relative of include) {
    const source = path.join(root, relative);
    if (!(await exists(source))) {
      console.error(`Missing required file: ${relative}`);
      process.exit(1);
    }
    const output = path.join(target, relative);
    await mkdir(path.dirname(output), { recursive: true });
    await cp(source, output, { recursive: true });
  }
  for (const relative of forbidden) {
    const output = path.join(target, relative);
    if (await exists(output)) await rm(output, { recursive: true, force: true });
  }
  console.log(`Exported public source to ${target}`);
}

main().catch((error) => {
  console.error(error);
  process.exit(1);
});
