import { mkdirSync } from 'node:fs';
import { dirname, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

const projectRoot = dirname(fileURLToPath(import.meta.url));
export const dataDir = resolve(process.env.TELEGRAM_GROUP_DATA_DIR || resolve(projectRoot, '.data'));
export const sessionPath = resolve(dataDir, 'telegram-session.json');

function createGroupsTable(db, table) {
  db.exec(`
    CREATE TABLE ${table} (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      username TEXT NOT NULL,
      link TEXT,
      type TEXT NOT NULL CHECK (type IN ('group', 'channel', 'bot', 'other')),
      members INTEGER,
      folder TEXT NOT NULL CHECK (folder IN ('added', 'saved', 'trash')),
      changed_at INTEGER NOT NULL
    ) STRICT
  `);
}

// keep older folder data when the database layout changes
function migrate(db) {
  db.exec('BEGIN IMMEDIATE');
  try {
    const { user_version: version } = db.prepare('PRAGMA user_version').get();
    if (version === 0) {
      const columns = db.prepare('PRAGMA table_info(groups)').all();
      if (!columns.length) {
        createGroupsTable(db, 'groups');
      } else {
        createGroupsTable(db, 'groups_migrated');
        const existingLink = columns.some(column => column.name === 'link') ? 'link' : 'NULL';
        db.exec(`
          INSERT INTO groups_migrated (id, title, username, link, type, members, folder, changed_at)
          SELECT id, title, username, ${existingLink}, type, members, folder, changed_at FROM groups;
          DROP TABLE groups;
          ALTER TABLE groups_migrated RENAME TO groups;
        `);
      }
    }
    if (version < 2) {
      db.exec('ALTER TABLE groups ADD COLUMN group_info TEXT; PRAGMA user_version=2;');
    }
    db.exec(`
      CREATE TABLE IF NOT EXISTS lookup_history (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        mode TEXT NOT NULL CHECK (mode IN ('search', 'scan')),
        query TEXT NOT NULL,
        cursor INTEGER NOT NULL,
        result_count INTEGER NOT NULL,
        sort_order INTEGER NOT NULL UNIQUE
      ) STRICT
    `);
    db.exec('COMMIT');
  } catch (error) {
    db.exec('ROLLBACK');
    db.close();
    throw error;
  }
}

export function openGroupStore(path = resolve(dataDir, 'groups.sqlite')) {
  if (path !== ':memory:') mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const db = new DatabaseSync(path, { timeout: 5000 });
  migrate(db);
  const columns = 'id, title, username, link, type, members, folder, group_info';
  const select = db.prepare('SELECT ' + columns + ' FROM groups ORDER BY changed_at DESC, id');
  const byId = db.prepare('SELECT ' + columns + ' FROM groups WHERE id=?');
  const byLink = db.prepare('SELECT ' + columns + " FROM groups WHERE link=? OR (link IS NULL AND username<>'' AND 'https://t.me/' || lower(username)=?) LIMIT 1");
  const statuses = db.prepare('SELECT id, folder FROM groups');
  const promote = db.prepare('UPDATE groups SET id=? WHERE id=?');
  const put = db.prepare(`
    INSERT INTO groups (id, title, username, link, type, members, folder, changed_at, group_info)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(id) DO UPDATE SET title=excluded.title, username=excluded.username, link=CASE WHEN excluded.username<>'' THEN excluded.link ELSE COALESCE(excluded.link, groups.link) END, type=excluded.type,
      members=COALESCE(excluded.members, groups.members), folder=excluded.folder, changed_at=excluded.changed_at, group_info=excluded.group_info
  `);
  const restoreSaved = db.prepare(`
    UPDATE groups SET folder='saved', changed_at=? WHERE id=? AND folder='trash'
  `);
  const clear = db.prepare('DELETE FROM groups WHERE folder=? RETURNING id');
  const refresh = db.prepare(`
    UPDATE groups SET title=?, username=?, link=CASE WHEN ?<>'' THEN ? ELSE COALESCE(?, link) END, type=?,
      members=COALESCE(?, members), group_info=? WHERE id=?
  `);
  const refreshPermissions = db.prepare("UPDATE groups SET group_info=? WHERE id=? AND folder=? AND type='group'");
  const historyRows = 'SELECT id, mode, query, cursor, result_count AS resultCount FROM lookup_history';
  const listHistory = db.prepare(historyRows + ' ORDER BY sort_order');
  const countHistory = db.prepare('SELECT COUNT(*) AS total FROM lookup_history');
  const findHistory = db.prepare(historyRows + ' WHERE id=?');
  const addHistory = db.prepare(`
    INSERT INTO lookup_history (mode, query, cursor, result_count, sort_order)
    VALUES (?, ?, ?, ?, (SELECT COALESCE(MIN(sort_order), 0) - 1 FROM lookup_history))
  `);
  const rerunHistory = db.prepare(`
    UPDATE lookup_history SET result_count=?, sort_order=(SELECT COALESCE(MAX(sort_order), 0) + 1 FROM lookup_history)
    WHERE id=?
  `);
  const deleteHistory = db.prepare('DELETE FROM lookup_history WHERE id=?');

  function transaction(action) {
    db.exec('BEGIN IMMEDIATE');
    try {
      const result = action();
      db.exec('COMMIT');
      return result;
    } catch (error) {
      db.exec('ROLLBACK');
      throw error;
    }
  }

  function linkOf(row) {
    return row.link ?? (row.username ? 'https://t.me/' + row.username.toLowerCase() : null);
  }

  function decode(record) {
    if (!record) return undefined;
    const { group_info, ...row } = record;
    if (group_info && row.type === 'group') row.groupInfo = JSON.parse(group_info);
    return row;
  }

  function keepGroupInfo(row, prior) {
    if (row.type === 'group') row = { ...row, groupInfo: { ...prior.groupInfo, ...row.groupInfo } };
    return row;
  }

  // prefer the telegram id when we already know which chat a link belongs to -jedcx
  function reconcile(row) {
    let prior = decode(byId.get(row.id));
    if (!prior) {
      const link = linkOf(row);
      if (!link) return row;
      prior = decode(byLink.get(link, link));
    }
    if (!prior) return row;
    if (row.id.startsWith('link:') && (row.id !== prior.id || row.type === 'other' && prior.type !== 'other')) {
      const { folder, ...knownRow } = prior;
      return keepGroupInfo({ ...knownRow, groupInfo: row.groupInfo }, prior);
    }
    if (row.id !== prior.id && prior.id.startsWith('link:')) promote.run(row.id, prior.id);
    return keepGroupInfo(row, prior);
  }

  function write(row, folder) {
    put.run(row.id, row.title, row.username ?? '', row.link ?? null, row.type, row.members, folder, Date.now(),
      row.groupInfo ? JSON.stringify(row.groupInfo) : null);
  }

  // file the batch together so a failed write leaves the folders as they were
  function moveAll(rows, folder, unfiledOnly = false, skipTrash = false) {
    return transaction(() => {
      let moved = 0;
      const transferredIds = new Set();
      for (const input of rows) {
        const direct = byId.get(input.id);
        const row = reconcile(input);
        const existing = direct ?? byId.get(row.id);
        if (skipTrash && existing?.folder === 'trash') continue;
        transferredIds.add(input.id);
        transferredIds.add(row.id);
        if (existing && (unfiledOnly || existing.folder === folder)) {
          // a resolved id can replace a provisional id without changing folders.
          if (!direct && row.id === input.id) write(row, existing.folder);
          continue;
        }
        write(row, folder);
        moved++;
      }
      return { moved, transferredIds: [...transferredIds] };
    });
  }

  return {
    list: () => select.all().map(decode),
    listHistory: () => listHistory.all(),
    historyCount: () => countHistory.get().total,
    findHistory: id => findHistory.get(id),
    addHistory: (mode, query, cursor, resultCount) => addHistory.run(mode, query, cursor, resultCount),
    rerunHistory: (id, resultCount) => rerunHistory.run(resultCount, id),
    deleteHistory: id => deleteHistory.run(id),
    get: id => decode(byId.get(id)),
    statuses: () => new Map(statuses.all().map(row => [row.id, row.folder])),
    move: (row, folder) => transaction(() => write(reconcile(row), folder)),
    saveAll: rows => moveAll(rows, 'saved', true).moved,
    addAll: rows => moveAll(rows, 'added', false, true).moved,
    transferAll: (rows, folder, skipTrash) => moveAll(rows, folder, false, skipTrash),
    restore: id => restoreSaved.run(Date.now(), id),
    clearTrash: () => clear.run('trash'),
    clearFolder: folder => clear.all(folder),
    refreshGroupPermissions(folder, checks) {
      return transaction(() => {
        const changed = [];
        for (const { id, groupInfo } of checks) {
          if (!Object.keys(groupInfo).length) continue;
          const prior = decode(byId.get(id));
          if (prior?.folder !== folder || prior.type !== 'group') continue;
          const updated = keepGroupInfo({ ...prior, groupInfo }, prior);
          refreshPermissions.run(JSON.stringify(updated.groupInfo), id, folder);
          changed.push(updated);
        }
        return changed;
      });
    },
    refresh(rows) {
      return transaction(() => {
        const results = new Map();
        for (const input of rows) {
          const row = reconcile(input);
          refresh.run(row.title, row.username ?? '', row.username ?? '', row.link ?? null, row.link ?? null, row.type, row.members,
            row.groupInfo ? JSON.stringify(row.groupInfo) : null, row.id);
          results.set(row.id, row);
        }
        return [...results.values()];
      });
    },
    close: () => db.close(),
  };
}


