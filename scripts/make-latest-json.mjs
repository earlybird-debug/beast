// Builds the Tauri updater manifest (latest.json) for a signed stable release.
// Usage: node scripts/make-latest-json.mjs <version> <signature-file> <installer-filename> <notes-file> <output-file>
import fs from 'node:fs';

const [version, sigFile, installerName, notesFile, output] = process.argv.slice(2);
if (!version || !sigFile || !installerName || !notesFile || !output) {
  console.error('Usage: node scripts/make-latest-json.mjs <version> <signature-file> <installer-filename> <notes-file> <output-file>');
  process.exit(1);
}
const signature = fs.readFileSync(sigFile, 'utf8').trim();
let decoded = '';
try {
  decoded = Buffer.from(signature, 'base64').toString('utf8');
} catch {
  decoded = '';
}
if (!signature || !decoded.startsWith('untrusted comment: signature from tauri secret key')) {
  console.error('Signature file does not look like a Tauri minisign signature.');
  process.exit(1);
}
const notes = fs.readFileSync(notesFile, 'utf8').trim();
const manifest = {
  version,
  notes,
  pub_date: new Date().toISOString().replace(/\.\d{3}Z$/, 'Z'),
  platforms: {
    'windows-x86_64': {
      signature,
      url: `https://github.com/earlybird-debug/beast/releases/download/v${version}/${installerName}`,
    },
  },
};
fs.writeFileSync(output, `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Wrote ${output} for v${version}`);
