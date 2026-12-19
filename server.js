/* Beast local server entrypoint. Domain logic lives in ./server/*.js. */
import http from 'node:http';
import {
  BACKUP_DIR,
  HOST,
  LIBRARY_FILE,
  PORT,
  SNAPSHOT_DIR,
  UPLOAD_DIR,
  requestCrossSite,
  requestOriginAllowed,
  sendJson,
} from './server/core.js';
import { cleanupOrphanUploads, ensureInitialized } from './server/bootstrap.js';
import { markMissedRemindersAtLaunch } from './server/reminders.js';
import { startSnapshotScheduler } from './server/backup.js';
import { handleApi } from './server/api.js';
import { serveStatic } from './server/static.js';

// The desktop launcher keeps a stdin pipe open. If the window process exits or
// crashes, the pipe closes and this server stops instead of staying orphaned.
if (process.env.BEAST_PARENT_WATCH === '1') {
  const stopWithParent = () => process.exit(0);
  process.stdin.on('end', stopWithParent);
  process.stdin.on('close', stopWithParent);
  process.stdin.on('error', stopWithParent);
  process.stdin.resume();
}

function hostAllowed(header) {
  if (!header) return false;
  try {
    const hostname = new URL(`http://${header}`).hostname.toLowerCase();
    return ['127.0.0.1', 'localhost', '[::1]', HOST.toLowerCase()].includes(hostname);
  } catch {
    return false;
  }
}

const server = http.createServer(async (req, res) => {
  try {
    if (!hostAllowed(req.headers.host)) {
      res.writeHead(403, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('Host not allowed');
      return;
    }
    const url = new URL(req.url || '/', `http://${req.headers.host || '127.0.0.1'}`);
    if (url.pathname.startsWith('/api/')) {
      if (requestCrossSite(req) || !requestOriginAllowed(req)) {
        sendJson(res, 403, { ok: false, error: 'Cross-origin requests to the local API are not allowed.' });
        return;
      }
      await handleApi(req, res, url);
      return;
    }
    if (req.method !== 'GET' && req.method !== 'HEAD') {
      res.writeHead(405, { 'Content-Type': 'text/plain; charset=utf-8', Allow: 'GET, HEAD' });
      res.end('Method not allowed');
      return;
    }
    await serveStatic(req, res, url);
  } catch (error) {
    console.error('[server]', error);
    if (!res.headersSent) {
      res.writeHead(500, { 'Content-Type': 'text/plain; charset=utf-8' });
      res.end('The local server could not finish that request.');
    } else if (!res.writableEnded) {
      res.end();
    }
  }
});

server.on('error', (error) => {
  if (error.code === 'EADDRINUSE') {
    console.error(`\nPort ${PORT} is already in use. Close the other app or start with another port:\n  PORT=4180 npm start\n`);
    process.exit(1);
  }
  console.error(error);
  process.exit(1);
});

await ensureInitialized();
await markMissedRemindersAtLaunch();
startSnapshotScheduler();

server.listen(PORT, HOST, () => {
  console.log('');
  console.log('  beast is running.');
  console.log(`  Open:     http://${HOST}:${PORT}`);
  console.log(`  Data:     ${LIBRARY_FILE}`);
  console.log(`  Uploads:  ${UPLOAD_DIR}`);
  console.log(`  Backups:  ${BACKUP_DIR}`);
  console.log(`  Snapshots: ${SNAPSHOT_DIR}`);
  console.log('');
});

const cleanupTimer = setInterval(cleanupOrphanUploads, 60 * 60 * 1000);
cleanupTimer.unref();
