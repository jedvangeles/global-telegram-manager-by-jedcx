import { createServer } from 'node:http';
import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { createTelegramSearch, TelegramProblem } from './telegram.mjs';
import { hasPostingPermissions, parseTelegramLink, usernamePattern } from './telegram-links.mjs';
import { openGroupStore } from './storage.mjs';
import { createAccountConfiguration } from './account.mjs';

const files = new Map([
  ['/', ['index.html', 'text/html; charset=utf-8']],
  ['/app.js', ['app.js', 'text/javascript; charset=utf-8']],
  ['/account.js', ['account.js', 'text/javascript; charset=utf-8']],
  ['/country-dialing.js', ['country-dialing.js', 'text/javascript; charset=utf-8']],
  ['/style.css', ['style.css', 'text/css; charset=utf-8']],
  ['/icon.svg', ['icon.svg', 'image/svg+xml']],
  ['/jedcx-logo.png', ['jedcx-logo.png', 'image/png']],
  ['/fonts/instrument-sans.woff2', ['fonts/instrument-sans.woff2', 'font/woff2']],
  ['/fonts/instrument-serif.woff2', ['fonts/instrument-serif.woff2', 'font/woff2']],
  ['/fonts/TG-Country-Flags.ttf', ['fonts/TG-Country-Flags.ttf', 'font/ttf']],
]);
// the server listens on this computer only -jedcx
const host = '127.0.0.1';

function respond(response, status, payload, contentType, retryAfter) {
  const headers = {
    'Content-Type': contentType || 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
    'X-Content-Type-Options': 'nosniff',
    'Content-Security-Policy': "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self'; font-src 'self'; connect-src 'self'; form-action 'self'; frame-ancestors 'none'; base-uri 'none'",
    'Referrer-Policy': 'no-referrer',
  };
  if (retryAfter) headers['Retry-After'] = String(retryAfter);
  response.writeHead(status, headers);
  response.end(contentType ? payload : JSON.stringify(payload));
}

// limit the request before the server parses it
async function readJson(request, limit = 4096) {
  if (!/^application\/json(?:\s*;|$)/i.test(request.headers['content-type'] || '')) {
    throw new TelegramProblem('Send a JSON request.', 415);
  }
  const chunks = [];
  let bytes = 0;
  for await (const chunk of request) {
    bytes += chunk.length;
    if (bytes > limit) {
      request.resume();
      throw new TelegramProblem('This request is too large.', 413);
    }
    chunks.push(chunk);
  }
  try {
    const data = JSON.parse(Buffer.concat(chunks));
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error();
    return data;
  } catch {
    throw new TelegramProblem('The request could not be read.', 400);
  }
}

const idPattern = /^(?:(?:channel|chat|user):[1-9]\d{0,19}|link:[a-f0-9]{64})$/;
const actionFolders = new Map([['add', 'added'], ['save', 'saved'], ['trash', 'trash']]);
const permanentFolders = new Set(actionFolders.values());
const bulkActions = new Set(['/api/library/add-all', '/api/library/save-all']);
const transferSources = new Set(['results', 'temporary', 'added', 'saved']);
const telegramTypes = new Set(['group', 'channel', 'bot', 'other']);
const badgeFolders = new Set(['added', 'saved']);
const refreshLimit = 5;

// check the browser copy of a temp row before it can go into a saved folder
function readTemporarySnapshot(row) {
  const { id, title, username, type, members, link } = row ?? {};
  if (typeof id !== 'string' || !idPattern.test(id) || typeof title !== 'string' || !title.trim() || title.length > 2048 ||
      typeof username !== 'string' || username && !usernamePattern.test(username) || !telegramTypes.has(type) ||
      members != null && (!Number.isSafeInteger(members) || members < 0)) return;
  const url = typeof link === 'string' ? parseTelegramLink(link)?.url : null;
  if (link != null && !url) return;
  if (id.startsWith('link:') && (!url || id !== 'link:' + createHash('sha256').update(url).digest('hex'))) return;
  return { id, title, username, type, members: members ?? null, link: url };
}

export function createApp({
  port = 8790, searchClient = createTelegramSearch(), store = openGroupStore(), account = createAccountConfiguration(),
} = {}) {
  const allowedHosts = new Set([`${host}:${port}`, `localhost:${port}`]);
  const recent = new Map();
  let searching = false;

  function library() {
    return { entries: store.list(), configured: searchClient.connected(),
      refreshRetryAfter: searchClient.refreshRetryAfter?.() ?? 0 };
  }

  const server = createServer(async (request, response) => {
    try {
      if (!allowedHosts.has(request.headers.host)) throw new TelegramProblem('Open this app from its local address.', 403);
      const path = request.url?.split('?')[0];
      const asset = files.get(path);
      if (request.method === 'GET' && asset) {
        const body = await readFile(new URL('./public/' + asset[0], import.meta.url));
        return respond(response, 200, body, asset[1]);
      }
      if (request.method === 'GET' && path === '/api/library') {
        return respond(response, 200, { ...library(), historyCount: store.historyCount() });
      }
      if (request.method === 'GET' && path === '/api/history') {
        return respond(response, 200, { history: store.listHistory() });
      }
      if (request.method !== 'POST' || !['/api/search', '/api/scan-chat', '/api/history/rerun', '/api/history/delete',
        '/api/library', '/api/library/add-all', '/api/library/save-all', '/api/library/transfer', '/api/library/refresh-permissions',
        '/api/library/clear-folder', '/api/trash/clear', '/api/account/reconfigure'].includes(path)) {
        throw new TelegramProblem('Page not found.', 404);
      }
      if (request.headers.origin !== 'http://' + request.headers.host) {
        throw new TelegramProblem('This action is only available from the local app.', 403);
      }

      const limit = path === '/api/library/transfer' ? 8 * 1024 * 1024 : bulkActions.has(path) ? 150000 : 4096;
      const body = await readJson(request, limit);
      if (path === '/api/account/reconfigure') {
        const changingSession = body.action === 'confirm' || body.action === 'sign-out';
        if (changingSession && searching) throw new TelegramProblem('Wait for the current Telegram lookup to finish.', 409);
        if (changingSession) searching = true;
        const clientGone = new AbortController();
        const abort = () => clientGone.abort();
        response.once('close', abort);
        try {
          const result = await account.handle(body, clientGone.signal);
          if (result.stage === 'signed-out') await searchClient.close().catch(() => {});
          return respond(response, 200, result);
        } finally {
          response.off('close', abort);
          if (changingSession) searching = false;
        }
      }
      if (path === '/api/library/refresh-permissions') {
        if (!badgeFolders.has(body.folder) || !Array.isArray(body.ids) || !body.ids.length || body.ids.length > refreshLimit ||
            body.ids.some(id => typeof id !== 'string' || !idPattern.test(id))) {
          throw new TelegramProblem('Choose Added Folder or Saved Folder and up to five groups to refresh.', 400);
        }
        if (searching) throw new TelegramProblem('A Telegram lookup is already running. Wait for it to finish.', 409);
        const rows = [];
        const completedIds = [];
        const known = [];
        for (const id of new Set(body.ids)) {
          const row = store.get(id);
          if (row?.folder === body.folder && row.type === 'group') {
            if (!hasPostingPermissions(row.groupInfo)) {
              rows.push(row);
              continue;
            }
            known.push(row);
          }
          completedIds.push(id);
        }
        if (!rows.length) return respond(response, 200, { completedIds, updated: known, reported: 0 });

        searching = true;
        const clientGone = new AbortController();
        const abort = () => clientGone.abort();
        response.on('close', abort);
        try {
          const signal = AbortSignal.any([clientGone.signal, AbortSignal.timeout(70000)]);
          const { checks, retryAfter } = await searchClient.refreshGroups(rows, signal);
          const updated = store.refreshGroupPermissions(body.folder, checks);
          for (const row of updated) {
            if (recent.has(row.id)) recent.get(row.id).groupInfo = row.groupInfo;
          }
          completedIds.push(...checks.map(check => check.id));
          const reported = checks.filter(({ groupInfo }) => hasPostingPermissions(groupInfo)).length;
          return respond(response, 200, { completedIds, updated: [...known, ...updated], reported, retryAfter });
        } finally {
          searching = false;
          response.off('close', abort);
        }
      }

      let historyEntry;
      if (path === '/api/history/rerun' || path === '/api/history/delete') {
        if (!Number.isSafeInteger(body.id) || body.id < 1) throw new TelegramProblem('Invalid History entry.', 400);
        if (path === '/api/history/delete') {
          store.deleteHistory(body.id);
          return respond(response, 200, { history: store.listHistory() });
        }
        historyEntry = store.findHistory(body.id);
        if (!historyEntry) throw new TelegramProblem('This History entry was deleted.', 404);
      }
      if (path === '/api/search' || path === '/api/scan-chat' || historyEntry) {
        const scan = historyEntry ? historyEntry.mode === 'scan' : path === '/api/scan-chat';
        const query = historyEntry?.query ?? (typeof body.query === 'string' ? body.query.trim().replace(/\s+/g, ' ') : '');
        if (query.length < 2 || query.length > 2048) throw new TelegramProblem('Enter a keyword, phrase, or Telegram link.', 400);
        const cursor = scan ? (historyEntry?.cursor ?? body.cursor ?? 0) : 0;
        if (scan && (!Number.isInteger(cursor) || cursor < 0 || cursor > 2147483647)) {
          throw new TelegramProblem('The next page could not be loaded. Start the scan again.', 400);
        }
        if (searching) throw new TelegramProblem('A search is already running. Wait for it to finish.', 409);
        searching = true;
        const clientGone = new AbortController();
        const abort = () => clientGone.abort();
        response.on('close', abort);
        try {
          const signal = AbortSignal.any([clientGone.signal, AbortSignal.timeout(scan ? 80000 : 50000)]);
          const { rows: found, notice, scan: scanDetails } = await searchClient.search(query, signal, scan ? { cursor } : undefined);
          const rows = store.refresh(found);
          if (historyEntry) store.rerunHistory(historyEntry.id, rows.length);
          else store.addHistory(scan ? 'scan' : 'search', query, cursor, rows.length);
          const folders = store.statuses();
          for (const row of rows) {
            recent.delete(row.id);
            recent.set(row.id, row);
          }
          while (recent.size > 2000) recent.delete(recent.keys().next().value);
          return respond(response, 200, {
            rows: rows.map(row => ({ ...row, folder: folders.get(row.id) || null })),
            notice,
            scan: scanDetails,
            refreshRetryAfter: searchClient.refreshRetryAfter?.() ?? 0,
            historyCount: store.historyCount(),
            entries: store.list(),
          });
        } finally {
          searching = false;
          response.off('close', abort);
        }
      }

      // check the source folder again in case another tab already moved the row
      if (path === '/api/library/transfer') {
        const { source, folder, ids, snapshots } = body;
        if (!transferSources.has(source) || !permanentFolders.has(folder) || source === folder || body.confirm !== true ||
            !Array.isArray(ids) || ids.some(id => typeof id !== 'string' || !idPattern.test(id))) {
          throw new TelegramProblem('Choose entries and confirm the destination folder.', 400);
        }
        const temporary = new Map();
        if (source === 'temporary' && Array.isArray(snapshots)) {
          for (const snapshot of snapshots) {
            const row = readTemporarySnapshot(snapshot);
            if (row) temporary.set(row.id, row);
          }
        }
        const rows = [];
        for (const id of new Set(ids)) {
          const stored = store.get(id);
          if (permanentFolders.has(source)) {
            if (stored?.folder === source) rows.push(stored);
          } else {
            const row = stored ?? recent.get(id) ?? temporary.get(id);
            if (!row) throw new TelegramProblem('Run the search again before filing these results.', 404);
            rows.push(row);
          }
        }
        const transfer = store.transferAll(rows, folder, body.bulk === true);
        return respond(response, 200, { ...library(), ...transfer });
      }

      if (bulkActions.has(path)) {
        if (!Array.isArray(body.ids) || body.ids.length > 2000 || body.ids.some(id => typeof id !== 'string' || !idPattern.test(id))) {
          throw new TelegramProblem('The selected results could not be filed.', 400);
        }
        const rows = [...new Set(body.ids)].map(id => recent.get(id) || store.get(id));
        if (rows.some(row => !row)) throw new TelegramProblem('Run the search again before filing these results.', 404);
        const added = path === '/api/library/add-all' ? store.addAll(rows) : store.saveAll(rows);
        return respond(response, 200, { ...library(), added });
      }

      if (path === '/api/library/clear-folder' || path === '/api/trash/clear') {
        const folder = path === '/api/trash/clear' ? 'trash' : body.folder;
        if (!permanentFolders.has(folder)) throw new TelegramProblem('Choose a permanent folder to clear.', 400);
        if (body.confirm !== true) throw new TelegramProblem('Confirm before clearing this folder.', 400);
        for (const { id } of store.clearFolder(folder)) {
          const row = recent.get(id);
          if (row) delete row.groupInfo;
        }
      } else {
        if (typeof body.id !== 'string' || !idPattern.test(body.id)) throw new TelegramProblem('This entry has an invalid Telegram ID.', 400);
        if (body.action === 'restore') {
          store.restore(body.id);
        } else if (actionFolders.has(body.action)) {
          const row = recent.get(body.id) || store.get(body.id);
          if (!row) throw new TelegramProblem('Run the search again to update this entry.', 404);
          store.move(row, actionFolders.get(body.action));
        } else {
          throw new TelegramProblem('This action is unavailable.', 400);
        }
      }
      return respond(response, 200, library());
    } catch (error) {
      if (response.destroyed) return;
      if (error instanceof TelegramProblem) {
        respond(response, error.status, { error: error.message }, undefined, error.retryAfter);
      } else {
        console.error('Local app error:', error.code || error.name);
        respond(response, 500, { error: 'The local app could not complete that action. Check the terminal and try again.' });
      }
    }
  });

  server.on('close', () => {
    store.close();
    account.close().catch(() => {});
    searchClient.close().catch(() => {});
  });
  return server;
}

if (process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const port = Number(process.env.PORT || 8790);
  if (!Number.isInteger(port) || port < 1 || port > 65535) {
    console.error('PORT must be a whole number from 1 to 65535.');
    process.exitCode = 1;
  } else {
    try {
      const server = createApp({ port });
      server.on('error', error => {
        console.error(error.code === 'EADDRINUSE'
          ? 'Port ' + port + ' is in use. Close the other instance, or use a different PORT.'
          : 'Could not start the local app.');
        process.exitCode = 1;
      });
      server.listen(port, host, () => {
        const url = 'http://' + host + ':' + port + '/';
        console.log('Telegram Global Search: ' + url);
        if (process.platform === 'win32' && process.argv.includes('--open')) {
          const browser = spawn('explorer.exe', [url], { detached: true, stdio: 'ignore' });
          browser.on('error', () => console.log('Open the address above in your browser.'));
          browser.unref();
        }
      });
    } catch (error) {
      console.error('Could not open the local database:', error.code || error.name);
      process.exitCode = 1;
    }
  }
}


