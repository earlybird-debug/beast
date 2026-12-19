// Extracts one version's section from USER_CHANGELOG.md for GitHub release notes.
// Usage: node scripts/release-notes-from-user-changelog.mjs <version> [output-file]
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const version = process.argv[2];
const output = process.argv[3];
if (!version) {
  console.error('Usage: node scripts/release-notes-from-user-changelog.mjs <version> [output-file]');
  process.exit(1);
}
const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const source = path.join(root, 'USER_CHANGELOG.md');
const text = fs.readFileSync(source, 'utf8').replace(/\r\n/g, '\n');
const lines = text.split('\n');
const heading = new RegExp(`^##\\s+${version.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?:\\s|$)`);
const start = lines.findIndex((line) => heading.test(line));
if (start < 0) {
  console.error(`USER_CHANGELOG.md has no section for version ${version}.`);
  process.exit(1);
}
let end = lines.length;
for (let index = start + 1; index < lines.length; index += 1) {
  if (/^##\s/.test(lines[index])) {
    end = index;
    break;
  }
}
const section = lines.slice(start, end).join('\n').trim();
if (!section) {
  console.error(`Version ${version} section in USER_CHANGELOG.md is empty.`);
  process.exit(1);
}
if (output) {
  fs.writeFileSync(output, `${section}\n`);
  console.log(`Wrote release notes for ${version} from USER_CHANGELOG.md to ${output}`);
} else {
  process.stdout.write(`${section}\n`);
}
