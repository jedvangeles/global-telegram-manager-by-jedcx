import { setupAccountDialog } from './account.js';

const byId = id => document.getElementById(id);
const form = byId('search-form');
const searchButton = byId('search-button');
const scanForm = byId('scan-form');
const scanButton = byId('scan-button');
const scanOlderButton = byId('scan-older');
const table = byId('rows');
const historyTable = byId('history-rows');
const clearDialog = byId('clear-dialog');
const clearButton = byId('clear-folder');
const clearSearchButton = byId('clear-search');
const bulkDialog = byId('bulk-dialog');
const bulkButtons = [...document.querySelectorAll('[data-bulk-folder]')];
const bulkSources = new Set(['results', 'temporary', 'added', 'saved']);
const showTemporary = byId('show-temporary');
const copyButton = byId('copy-links');
const downloadButton = byId('download-links');
const copyIcon = byId('copy-link-icon');
const refreshButton = byId('refresh-permissions');
const folderSearch = byId('folder-search');
const folderQueries = { results: '', temporary: '', added: '', saved: '', trash: '' };
const badgeRefreshes = new Map();
const refreshBatchSize = 5;
const permissionPanel = byId('permission-filters');
const permissionOptions = byId('permission-options');
const permissionMatch = byId('permission-match');
const resetPermissions = byId('reset-permissions');
const folderPermissions = Object.fromEntries(['added', 'saved'].map(folder => [folder, { badges: new Set(), match: 'all' }]));
const sortButtons = [...document.querySelectorAll('[data-sort]')];
const views = [...document.querySelectorAll('[data-view]')];
const types = [...document.querySelectorAll('[data-type]')];
const viewNames = { results: 'Search Results', temporary: 'Temporary Folder', added: 'Added Folder', saved: 'Saved Folder', trash: 'Trash Bin', history: 'History' };
const storageColors = { temporary: 'temp', added: 'added', saved: 'saved', trash: 'trash', history: 'stored-history' };
const exportNames = { results: 'search-results', temporary: 'temporary', added: 'added', saved: 'saved', trash: 'trash-bin' };
const folderLabels = { added: 'Added', saved: 'Saved', trash: 'Trash' };
const actionLabels = { move: 'Move', add: 'Add', save: 'Save', trash: 'Remove' };
const actionFolders = { add: 'added', save: 'saved', trash: 'trash' };
const rowActions = {
  results: ['move', 'add', 'save', 'trash'],
  temporary: ['add', 'save', 'trash'],
  added: ['move', 'save', 'trash'],
  saved: ['move', 'add', 'trash'],
  trash: ['move', 'add', 'save'],
};
const folderEmpty = {
  temporary: 'Use Move on a row or Move All in Search Results to include entries here.',
  added: 'Use Add to move a result here.',
  saved: 'Use Save to move a result here.',
  trash: 'Trashed entries appear here.',
};
const typeNames = { group: 'Group', channel: 'Channel', bot: 'Bot', other: 'Other' };
const number = new Intl.NumberFormat();
const alphabet = new Intl.Collator(undefined, { numeric: true, sensitivity: 'base' });
const mediaPermissions = [['text', 'Text'], ['photo', 'Photo'], ['video', 'Video']];
const permissionStates = ['allowed', 'blocked'];
const [directJoin, joinRequest] = [
  { key: 'direct-join', label: 'direct join', description: 'Telegram allows joining without admin approval. Post-join verification can still apply.' },
  { key: 'approval', label: 'join request', description: 'Telegram requires an administrator to approve join requests.' },
];
const starsBadge = { key: 'stars', label: 'stars', state: 'stars' };

let entries = [];
let history = [];
let historyCount = 0;
let historyRevision = 0;
let historyLoading = false;
let results = [];
const removedThisSearch = new Set();
// temp rows stay in this tab and clear on reload -jedcx
const temporaryRows = new Map();
const temporaryLinks = new Map();
const temporaryVisible = { added: false, saved: false };
let query = '';
let view = 'results';
let filter = 'all';
let sortColumn = '';
let sortDirection = 1;
let searching = '';
let changing = false;
let pendingTransfer;
let refreshingFolder = '';
let scanPosition = null;
let permissionRetryAt = 0;
let permissionClock;

async function request(path, body) {
  const options = body === undefined ? {} : {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  };
  let response;
  try {
    response = await fetch(path, options);
  } catch {
    throw new Error('Could not reach the local app. Check that the server is still running.');
  }
  const payload = await response.json().catch(() => null);
  if (!response.ok || !payload) {
    const error = new Error(payload?.error ?? 'The local app returned an unreadable response.');
    error.status = response.status;
    error.retryAfter = Number(response.headers?.get('Retry-After'));
    throw error;
  }
  return payload;
}

function message(id, text = '', error = false) {
  const element = byId(id);
  element.textContent = text;
  element.dataset.error = String(error);
}

function showConnection(ready) {
  const connection = byId('connection');
  connection.dataset.ready = String(ready);
  connection.textContent = ready ? 'Account configured' : 'Setup required';
  byId('reconfigure-account').textContent = ready ? 'Reconfigure Account' : 'Configure Account';
  byId('setup').hidden = ready;
}

function element(name, text, className) {
  const node = document.createElement(name);
  if (text) node.textContent = text;
  if (className) node.className = className;
  return node;
}

function rowButton(action, row, folder) {
  const text = actionLabels[action];
  const button = element('button', text, action === 'trash' ? 'danger' : 'secondary');
  button.type = 'button';
  button.dataset.action = action;
  button.dataset.id = row.id;
  button.setAttribute('aria-label', text + ' ' + row.title);
  button.disabled = Boolean(changing || searching ||
    (action === 'move' ? temporaryId(row) : folder === actionFolders[action]));
  if (action === 'move') button.title = 'Include in Temporary Folder';
  return button;
}

function entryLink(row) {
  return row.link || (row.username ? 'https://t.me/' + row.username.toLowerCase() : '');
}

function temporaryId(row) {
  if (temporaryRows.has(row.id)) return row.id;
  const alias = temporaryLinks.get(entryLink(row));
  if (alias && (alias.startsWith('link:') || row.id.startsWith('link:'))) return alias;
}

function rememberTemporary(row, previousId = row.id) {
  const previous = temporaryRows.get(previousId);
  if (previousId !== row.id && row.id.startsWith('link:')) return;
  const previousLink = previous && entryLink(previous);
  if (previousLink && temporaryLinks.get(previousLink) === previousId) temporaryLinks.delete(previousLink);
  if (previousId !== row.id) temporaryRows.delete(previousId);
  const snapshot = { ...row, members: row.members ?? previous?.members ?? null };
  temporaryRows.set(row.id, snapshot);
  const url = entryLink(snapshot);
  if (url) temporaryLinks.set(url, row.id);
}

function syncTemporary(rows) {
  for (const row of rows) {
    const id = temporaryId(row);
    if (id) rememberTemporary(row, id);
  }
}

function includeTemporary(rows) {
  const before = temporaryRows.size;
  for (const row of rows) {
    const existing = temporaryId(row);
    if (!existing || existing !== row.id) rememberTemporary(row, existing);
  }
  const added = temporaryRows.size - before;
  message('action-status', added
    ? 'Included ' + number.format(added) + (added === 1 ? ' entry' : ' entries') + ' in Temporary Folder.'
    : 'These entries are already in Temporary Folder.');
  render();
}

function rowsInView(panel = view) {
  if (panel === 'results') return results.filter(row => !removedThisSearch.has(row.id));
  if (panel === 'temporary') return [...temporaryRows.values()];
  return entries.filter(row => row.folder === panel);
}

function transferEntries(source, folder, rows, bulk = false) {
  const body = { source, folder, ids: rows.map(row => row.id), confirm: true, ...(bulk ? { bulk: true } : {}) };
  if (source === 'temporary') {
    body.snapshots = rows.map(({ id, title, username, type, members, link }) => ({ id, title, username, type, members, link }));
  }
  return changeEntry('/api/library/transfer', body, ({ moved }) => moved
    ? 'Transferred ' + number.format(moved) + (moved === 1 ? ' entry' : ' entries') + ' to ' + viewNames[folder] + '.'
    : 'No entries needed to be moved to ' + viewNames[folder] + '.');
}

function needsBadgeRefresh(row) {
  return row.type === 'group' && !mediaPermissions.some(([key]) => {
    const state = row.groupInfo?.[key];
    return state === 'allowed' || state === 'blocked';
  });
}

// missing permissions have no badge. color comes from the saved state
function permissionBadges(row) {
  if (row.type !== 'group') return [];
  const info = row.groupInfo ?? {};
  const badges = [];
  if (info.stars > 0) {
    const fee = number.format(info.stars) + (info.stars === 1 ? ' Star' : ' Stars');
    badges.push({ ...starsBadge, description: 'Telegram reports a fee of ' + fee + ' per message. Some members may be exempt.' });
  }
  for (const [key, name] of mediaPermissions) {
    const state = info[key];
    if (!permissionStates.includes(state)) continue;
    badges.push({ key: key + '-' + state, label: key, state,
      description: name + ' under the group’s default permissions · ' + state + '. New-member restrictions can still apply.' });
  }
  if (info.joinMethod === 'open') badges.push(directJoin);
  if (info.joinMethod === 'approval') badges.push(joinRequest);
  return badges;
}

function permissionFieldset(name, options) {
  const group = element('fieldset', '', 'permission-option-group');
  group.append(element('legend', name));
  for (const [value, label] of options) {
    const checkbox = element('input');
    checkbox.type = 'checkbox';
    checkbox.value = value;
    const option = element('label');
    option.append(checkbox, label);
    group.append(option);
  }
  return group;
}

for (const [key] of mediaPermissions) {
  permissionOptions.append(permissionFieldset(key, permissionStates.map(state => [key + '-' + state, state])));
}
permissionOptions.append(permissionFieldset('joining', [directJoin, joinRequest].map(({ key, label }) => [key, label])));
permissionOptions.append(permissionFieldset('payment', [[starsBadge.key, 'stars required']]));
const permissionCheckboxes = [...permissionOptions.querySelectorAll('input')];

function rowsOfSelectedType(rows) {
  return filter === 'all' ? rows : rows.filter(row => row.type === filter);
}

// bulk actions follow the type filter and skip removed rows
function eligibleBulkRows(rows, stored) {
  return rowsOfSelectedType(rows).filter(row => !removedThisSearch.has(row.id) && stored.get(row.id)?.folder !== 'trash');
}

function filterRows(rows) {
  const text = (folderQueries[view] ?? '').trim().toLowerCase();
  const permissions = folderPermissions[view];
  return rowsOfSelectedType(rows).filter(row => {
    if (text && ![row.title, row.username, entryLink(row)].some(value => value?.toLowerCase().includes(text))) return false;
    if (!permissions?.badges.size) return true;
    const actual = new Set(permissionBadges(row).map(badge => badge.key));
    const selected = [...permissions.badges];
    return permissions.match === 'any' ? selected.some(key => actual.has(key)) : selected.every(key => actual.has(key));
  });
}

function sortRows(rows) {
  if (!sortColumn) {
    return temporaryVisible[view]
      ? [...rows].sort((a, b) => Number(Boolean(temporaryId(b))) - Number(Boolean(temporaryId(a))))
      : rows;
  }
  return [...rows].sort((a, b) => {
    if (sortColumn === 'title') return sortDirection * alphabet.compare(a.title, b.title);
    if (a.members === null || b.members === null) return Number(a.members === null) - Number(b.members === null);
    return sortDirection * (a.members - b.members);
  });
}

function displayRows(rows, stored) {
  const withCounts = filterRows(rows).map(row => ({
    ...row, members: row.members ?? stored.get(row.id)?.members ?? null,
  }));
  return sortRows(withCounts);
}

function renderRefreshButton() {
  const available = view in folderPermissions;
  const waiting = Math.max(0, Math.ceil((permissionRetryAt - Date.now()) / 1000));
  const pending = badgeRefreshes.has(view);
  refreshButton.hidden = !available;
  refreshButton.disabled = Boolean(changing || searching || waiting || !pending && !rowsInView().some(needsBadgeRefresh));
  refreshButton.textContent = refreshingFolder === view ? 'Refreshing permissions…'
    : pending ? 'Continue Permission Refresh' : 'Refresh Permissions';
  byId('permission-wait').textContent = available && waiting
    ? 'Telegram paused checks. Continue in ' + number.format(waiting) + (waiting === 1 ? ' second.' : ' seconds.')
    : '';
  return waiting;
}

function setPermissionCooldown(seconds) {
  clearInterval(permissionClock);
  permissionRetryAt = Number.isSafeInteger(seconds) && seconds > 0 ? Date.now() + seconds * 1000 : 0;
  if (renderRefreshButton()) {
    permissionClock = setInterval(() => {
      if (!renderRefreshButton()) clearInterval(permissionClock);
    }, 1000);
  }
}

function renderRow(row, folder) {
  const tr = element('tr');
  const description = element('td');
  const heading = element('div', '', 'entry-heading');
  const linkLine = element('div', '', 'entry-link');
  const url = entryLink(row);
  const copy = element('button', '', 'copy-entry-link');
  copy.type = 'button';
  copy.title = url ? 'Copy Telegram link' : 'Individual link unavailable';
  copy.setAttribute('aria-label', url ? 'Copy Telegram link for ' + row.title : copy.title + ' for ' + row.title);
  copy.disabled = !url;
  copy.append(copyIcon.content.cloneNode(true));
  copy.addEventListener('click', () => copyText(url, 'Copied Telegram link.',
    'Clipboard unavailable. Copy the link shown under the Telegram name.'));
  heading.append(element('strong', row.title, 'entry-title'), copy);
  if (url) {
    const link = element('a', url);
    link.href = url;
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    linkLine.append(link);
  } else {
    linkLine.append(element('span', 'Individual link unavailable', 'unavailable'));
  }
  if (folder) linkLine.append(element('span', folderLabels[folder], 'tag ' + folder));
  if ((!(view in temporaryVisible) || temporaryVisible[view]) && temporaryId(row)) {
    linkLine.append(element('span', 'temp', 'tag temp'));
  }
  for (const badge of view in folderPermissions ? permissionBadges(row) : []) {
    const tag = element('span', badge.label, 'tag permission-' + (badge.state ?? 'unknown'));
    tag.title = badge.description;
    tag.setAttribute('role', 'img');
    tag.setAttribute('aria-label', badge.label + ' · ' + badge.description);
    linkLine.append(tag);
  }
  description.append(heading, linkLine);

  tr.append(description, element('td', typeNames[row.type] || 'Other'),
    element('td', row.members === null ? '—' : number.format(row.members), 'audience'));
  if (rowActions[view]) {
    const actionsCell = element('td');
    const actions = element('div', '', 'row-actions');
    actions.append(...rowActions[view].map(action => rowButton(action, row, folder)));
    actionsCell.append(actions);
    tr.append(actionsCell);
  }
  return tr;
}

function renderHistory() {
  byId('result-count').textContent = historyLoading ? '' :
    number.format(history.length) + (history.length === 1 ? ' entry' : ' entries');
  byId('table-wrap').hidden = true;
  byId('history-table-wrap').hidden = !history.length;
  byId('empty').hidden = history.length > 0;
  byId('empty-message').textContent = historyLoading ? 'Loading History…' : 'Completed searches and scans will appear here.';
  const rows = document.createDocumentFragment();
  for (const item of history) {
    const row = element('tr');
    const queryCell = element('td');
    queryCell.append(element('strong', item.query, 'entry-title'));
    if (item.cursor) queryCell.append(element('small', 'Older messages', 'history-detail'));
    const modeCell = element('td');
    modeCell.append(element('span', item.mode, 'tag history-type'));
    const actionsCell = element('td');
    const actions = element('div', '', 'row-actions');
    for (const [action, label, style] of [['rerun', item.mode, 'secondary'], ['delete', 'delete', 'danger']]) {
      const button = element('button', label, style);
      button.type = 'button';
      button.dataset.historyAction = action;
      button.dataset.historyId = item.id;
      button.setAttribute('aria-label', label + ' ' + item.query);
      button.disabled = Boolean(searching || changing || historyLoading);
      actions.append(button);
    }
    actionsCell.append(actions);
    row.append(queryCell, modeCell, element('td', number.format(item.resultCount), 'audience'), actionsCell);
    rows.append(row);
  }
  historyTable.replaceChildren(rows);
}

function render() {
  const stored = new Map(entries.map(row => [row.id, row]));
  const counts = { temporary: temporaryRows.size, added: 0, saved: 0, trash: 0 };
  for (const row of entries) counts[row.folder]++;
  const currentResults = rowsInView('results');
  const current = view === 'results' ? currentResults : rowsInView();
  const displayed = displayRows(current, stored);
  const isHistory = view === 'history';
  const isTemporary = view === 'temporary';
  const isResults = view === 'results';
  const canExport = view in exportNames;
  const busy = Boolean(changing || searching);
  const hasPermissions = view in folderPermissions;

  for (const [folder, count] of Object.entries(counts)) byId(folder + '-count').textContent = count;
  byId('results-count').textContent = currentResults.length;
  byId('history-count').textContent = historyCount;
  byId('view-title').textContent = viewNames[view];
  const storageNote = byId('storage-note');
  const storageColor = storageColors[view];
  storageNote.hidden = !storageColor;
  storageNote.className = storageColor ? 'tag ' + storageColor : 'tag';
  storageNote.textContent = view === 'temporary' ? 'clears next session' : storageColor ? 'stored permanently' : '';
  byId('folder-search-panel').hidden = isHistory;
  permissionPanel.hidden = !hasPermissions;
  if (!isHistory) {
    byId('folder-search-label').textContent = (isResults ? 'Filter ' : 'Search ') + viewNames[view];
    if (folderSearch.value !== folderQueries[view]) folderSearch.value = folderQueries[view];
  }
  if (hasPermissions) {
    const { badges, match } = folderPermissions[view];
    for (const box of permissionCheckboxes) box.checked = badges.has(box.value);
    permissionMatch.value = match;
    byId('permission-filter-count').textContent = badges.size ? '(' + badges.size + ')' : '';
    resetPermissions.disabled = !badges.size && match === 'all';
  }
  for (const button of views) button.setAttribute('aria-pressed', button.dataset.view === view);
  for (const button of types) button.setAttribute('aria-pressed', button.dataset.type === filter);
  byId('result-filters').hidden = isHistory;
  byId('temporary-switch').hidden = !hasPermissions;
  showTemporary.checked = Boolean(temporaryVisible[view]);
  clearButton.hidden = !canExport || isResults;
  clearButton.textContent = view === 'trash' ? 'Clear Trash Bin' : isTemporary ? 'Clear All' : 'Clear Folder';
  clearButton.disabled = busy || !counts[view];
  clearSearchButton.hidden = !isResults;
  clearSearchButton.disabled = busy || (!query && !results.length && !byId('search-status').textContent);
  byId('bulk-actions').hidden = !bulkSources.has(view);
  const bulkRows = eligibleBulkRows(current, stored);
  for (const button of bulkButtons) {
    const folder = button.dataset.bulkFolder;
    button.hidden = view === folder;
    button.disabled = busy || !bulkRows.some(row => folder === 'temporary'
      ? !temporaryId(row) : stored.get(row.id)?.folder !== folder);
  }
  copyButton.hidden = downloadButton.hidden = !canExport;
  copyButton.disabled = downloadButton.disabled = !canExport || !displayed.some(entryLink);
  renderRefreshButton();
  scanOlderButton.hidden = view !== 'results' || !scanPosition?.nextCursor;
  scanOlderButton.disabled = Boolean(changing || searching);
  for (const button of sortButtons) {
    const selected = button.dataset.sort === sortColumn;
    const head = button.closest('th');
    if (selected) head.setAttribute('aria-sort', sortDirection === 1 ? 'ascending' : 'descending');
    else head.removeAttribute('aria-sort');
    button.querySelector('span').textContent = selected ? (sortDirection === 1 ? '↑' : '↓') : '↕';
    const first = button.dataset.sort === 'title' ? 1 : -1;
    const next = !selected ? (first === 1 ? 'ascending' : 'descending')
      : sortDirection === first ? (first === 1 ? 'descending' : 'ascending') : 'default order';
    button.title = 'Next sort: ' + next;
  }
  searchButton.disabled = scanButton.disabled = busy;
  byId('reconfigure-account').disabled = busy;
  searchButton.textContent = searching === 'search' ? 'Searching…' : 'Search Telegram';
  scanButton.textContent = searching === 'scan' ? 'Scanning…' : 'Scan Chat';
  if (isHistory) {
    renderHistory();
    return;
  }
  byId('history-table-wrap').hidden = true;

  const searchActive = Boolean(folderQueries[view]?.trim() || folderPermissions[view]?.badges.size);
  const count = filter === 'all' && !searchActive ? number.format(current.length) : number.format(displayed.length) + ' of ' + number.format(current.length);
  const suffix = view === 'results' ? ' for “' + query + '”' : '';
  byId('result-count').textContent = view === 'results' && !query ? '' : count + ' ' + (current.length === 1 ? 'entry' : 'entries') + suffix;
  byId('table-wrap').hidden = displayed.length === 0;
  byId('empty').hidden = displayed.length > 0;
  if (!displayed.length) {
    byId('empty-message').textContent = current.length ? 'No entries match your filters.'
      : folderEmpty[view] ?? (searching ? 'Waiting for Telegram to return matches…'
        : results.length ? 'The remaining entries from this search are in Trash Bin.'
          : scanPosition ? 'No Telegram links were found in this batch of messages.'
            : query ? 'Telegram returned no matches for this input.'
            : 'Enter a keyword or paste a Telegram link to get started.');
  }
  table.replaceChildren(...displayed.map(row => renderRow(row, stored.get(row.id)?.folder)));
}

async function loadLibrary() {
  const check = byId('check-connection');
  const revision = historyRevision;
  check.disabled = true;
  try {
    const payload = await request('/api/library');
    entries = payload.entries;
    syncTemporary(entries);
    if (revision === historyRevision) historyCount = payload.historyCount;
    showConnection(payload.configured);
    setPermissionCooldown(payload.refreshRetryAfter);
    render();
  } catch (error) {
    message('search-status', error.message, true);
  } finally {
    check.disabled = false;
  }
}

async function loadHistory() {
  if (historyLoading || changing) return;
  const revision = historyRevision;
  historyLoading = true;
  render();
  try {
    const payload = await request('/api/history');
    if (revision === historyRevision) {
      history = payload.history;
      historyCount = history.length;
    }
  } catch (error) {
    message('action-status', error.message, true);
  } finally {
    historyLoading = false;
    render();
    if (view === 'history' && revision !== historyRevision) loadHistory();
  }
}

async function changeEntry(path, body, feedback, focusBack) {
  if (changing || searching) return;
  changing = true;
  message('action-status');
  render();
  try {
    const payload = await request(path, body);
    if (payload.entries) {
      entries = payload.entries;
      syncTemporary(entries);
      showConnection(payload.configured);
    }
    if (payload.history) {
      history = payload.history;
      historyCount = history.length;
      historyRevision++;
    }
    const affected = payload.transferredIds ?? (body.id ? [body.id] : []);
    const trashed = body.action === 'trash' || body.folder === 'trash' && payload.transferredIds;
    for (const id of affected) {
      if (trashed) removedThisSearch.add(id);
      else removedThisSearch.delete(id);
    }
    message('action-status', typeof feedback === 'function' ? feedback(payload) : feedback);
  } catch (error) {
    message('action-status', error.message, true);
  } finally {
    changing = false;
    render();
    if (focusBack?.id) {
      focusRow(focusBack.id);
    } else if (focusBack) {
      (clearButton.disabled ? views.find(button => button.dataset.view === view) : clearButton).focus();
    }
  }
}

function focusRow(id) {
  const sameRow = Array.from(table.querySelectorAll('button[data-id]:enabled')).find(button => button.dataset.id === id);
  (sameRow ?? views.find(button => button.dataset.view === view)).focus();
}

function applyBadgeUpdates(rows) {
  const updates = new Map(rows.map(row => [row.id, row]));
  entries = entries.map(row => updates.get(row.id) ?? row);
}

// keep the rest of the queue when telegram asks us to wait
async function refreshFolderBadges() {
  const folder = view;
  if (changing || searching || permissionRetryAt > Date.now() || !(folder in folderPermissions)) return;
  let task = badgeRefreshes.get(folder);
  if (!task) {
    const ids = new Set(rowsInView(folder).filter(needsBadgeRefresh).map(row => row.id));
    if (!ids.size) return;
    task = { ids, total: ids.size, reported: 0 };
    badgeRefreshes.set(folder, task);
  }
  const progress = () => viewNames[folder] + ' · ' + number.format(task.total - task.ids.size) +
    ' of ' + number.format(task.total) + ' groups processed. Telegram reported posting permissions for ' +
    number.format(task.reported) + '.';
  changing = true;
  refreshingFolder = folder;
  message('action-status', progress());
  render();
  try {
    while (task.ids.size) {
      const ids = Array.from(task.ids).slice(0, refreshBatchSize);
      const payload = await request('/api/library/refresh-permissions', { folder, ids });
      applyBadgeUpdates(payload.updated);
      task.reported += payload.reported;
      for (const id of payload.completedIds) task.ids.delete(id);
      message('action-status', progress());
      render();
      if (payload.retryAfter) {
        setPermissionCooldown(payload.retryAfter);
        if (task.ids.size) return;
      }
      if (payload.completedIds.length < ids.length) {
        message('action-status', progress() + ' The current check timed out. Select Continue Permission Refresh to finish.');
        return;
      }
    }
    badgeRefreshes.delete(folder);
  } catch (error) {
    if (error.status === 401) showConnection(false);
    if (error.status === 429 && error.retryAfter > 0) setPermissionCooldown(error.retryAfter);
    message('action-status', progress() + ' ' + error.message, true);
  } finally {
    changing = false;
    refreshingFolder = '';
    render();
  }
}

async function runLookup(input, mode, cursor = 0, historyId) {
  if (searching || changing) return;
  const value = input.trim().replace(/\s+/g, ' ');
  if (value.length < 2) {
    message('search-status', 'Enter at least two characters.', true);
    return;
  }
  const scan = mode === 'scan';
  searching = mode;
  view = 'results';
  if (historyId || (scan && !cursor)) filter = 'all';
  message('action-status');
  message('search-status', (scan ? 'Scanning chat history for “' : 'Searching Telegram for “') + value + '”…');
  render();
  try {
    const route = historyId ? '/api/history/rerun' : scan ? '/api/scan-chat' : '/api/search';
    const body = historyId ? { id: historyId } : scan ? { query: value, cursor } : { query: value };
    const payload = await request(route, body);
    query = value;
    results = payload.rows;
    folderQueries.results = '';
    historyCount = payload.historyCount;
    historyRevision++;
    removedThisSearch.clear();
    entries = payload.entries;
    syncTemporary(results);
    syncTemporary(entries);
    scanPosition = scan ? { query: value, nextCursor: payload.scan?.nextCursor } : null;
    view = 'results';
    showConnection(true);
    setPermissionCooldown(payload.refreshRetryAfter);
    const scanned = payload.scan?.scanned;
    const summary = scan && Number.isInteger(scanned)
      ? 'Scanned ' + number.format(scanned) + (scanned === 1 ? ' message.' : ' messages.') +
        (scanPosition.nextCursor ? ' Use Scan older messages to continue.' : '')
      : '';
    message('search-status', [summary, payload.notice].filter(Boolean).join(' '));
  } catch (error) {
    if (error.status === 401) showConnection(false);
    if (error.status === 429 && error.retryAfter > 0) setPermissionCooldown(error.retryAfter);
    message('search-status', error.message, true);
  } finally {
    searching = '';
    render();
  }
}

form.addEventListener('submit', event => {
  event.preventDefault();
  runLookup(byId('query').value, 'search');
});
scanForm.addEventListener('submit', event => {
  event.preventDefault();
  runLookup(byId('scan-query').value, 'scan');
});
scanOlderButton.addEventListener('click', () => {
  if (scanPosition?.nextCursor) runLookup(scanPosition.query, 'scan', scanPosition.nextCursor);
});

for (const button of views) {
  button.addEventListener('click', () => {
    view = button.dataset.view;
    filter = 'all';
    message('action-status');
    render();
    if (view === 'history') loadHistory();
  });
}
historyTable.addEventListener('click', event => {
  const button = event.target.closest('button[data-history-action]');
  if (!button) return;
  const item = history.find(entry => entry.id === Number(button.dataset.historyId));
  if (!item) return;
  if (button.dataset.historyAction === 'delete') {
    changeEntry('/api/history/delete', { id: item.id }, 'History entry deleted.');
  } else {
    byId(item.mode === 'scan' ? 'scan-query' : 'query').value = item.query;
    runLookup(item.query, item.mode, item.cursor, item.id);
  }
});
for (const button of types) {
  button.addEventListener('click', () => {
    filter = button.dataset.type;
    render();
  });
}
folderSearch.addEventListener('input', () => {
  folderQueries[view] = folderSearch.value;
  render();
});
showTemporary.addEventListener('change', () => {
  if (!(view in temporaryVisible)) return;
  temporaryVisible[view] = showTemporary.checked;
  render();
});
permissionOptions.addEventListener('change', () => {
  folderPermissions[view].badges = new Set(permissionCheckboxes.filter(box => box.checked).map(box => box.value));
  render();
});
permissionMatch.addEventListener('change', () => {
  folderPermissions[view].match = permissionMatch.value;
  render();
});
resetPermissions.addEventListener('click', () => {
  folderPermissions[view] = { badges: new Set(), match: 'all' };
  render();
});
table.addEventListener('click', event => {
  const button = event.target.closest('button[data-action]');
  if (!button) return;
  const { action, id } = button.dataset;
  if (action === 'move') {
    if (changing || searching) return;
    const row = rowsInView().find(row => row.id === id);
    if (row) {
      includeTemporary([row]);
      focusRow(id);
    }
    return;
  }
  const feedback = {
    add: 'Moved to Added Folder.',
    save: 'Moved to Saved Folder.',
    trash: 'Moved to Trash Bin.',
  };
  if (view === 'temporary') {
    const row = temporaryRows.get(id);
    if (row) transferEntries(view, actionFolders[action], [row]).then(() => focusRow(id));
  } else {
    changeEntry('/api/library', { action, id }, feedback[action], { id });
  }
});
for (const button of sortButtons) {
  button.addEventListener('click', () => {
    const column = button.dataset.sort;
    const first = column === 'title' ? 1 : -1;
    if (sortColumn !== column) {
      sortColumn = column;
      sortDirection = first;
    } else if (sortDirection === first) {
      sortDirection = -first;
    } else {
      sortColumn = '';
    }
    render();
  });
}

clearSearchButton.addEventListener('click', () => {
  if (view !== 'results' || changing || searching) return;
  results = [];
  folderQueries.results = '';
  query = '';
  scanPosition = null;
  removedThisSearch.clear();
  message('search-status');
  message('action-status');
  render();
  byId('query').focus();
});
for (const button of bulkButtons) {
  button.addEventListener('click', () => {
    if (!bulkSources.has(view) || button.disabled || button.hidden) return;
    const folder = button.dataset.bulkFolder;
    const stored = new Map(entries.map(row => [row.id, row]));
    const rows = eligibleBulkRows(rowsInView(), stored);
    if (!rows.length) return;
    pendingTransfer = { source: view, folder, rows };
    byId('bulk-description').textContent = 'Transfer ' + number.format(rows.length) +
      (rows.length === 1 ? ' entry to ' : ' entries to ') + viewNames[folder] + '.';
    byId('bulk-confirm').className = folder === 'trash' ? 'danger' : 'primary';
    bulkDialog.returnValue = '';
    bulkDialog.showModal();
  });
}
bulkDialog.addEventListener('close', async () => {
  const pending = pendingTransfer;
  pendingTransfer = undefined;
  if (!pending || bulkDialog.returnValue !== 'transfer' || changing || searching) return;
  const { source, folder, rows } = pending;
  if (folder === 'temporary') includeTemporary(rows);
  else await transferEntries(source, folder, rows, true);
  if (view === source) {
    const button = bulkButtons.find(button => button.dataset.bulkFolder === folder);
    (button.disabled ? folderSearch : button).focus();
  }
});
refreshButton.addEventListener('click', refreshFolderBadges);

// export the same filtered links shown by the table
function exportText() {
  const stored = new Map(entries.map(row => [row.id, row]));
  const links = [...new Set(displayRows(rowsInView(), stored).map(entryLink).filter(Boolean))];
  return links.length ? links.join('\n') + '\n' : '';
}

async function copyText(text, success, failure) {
  if (!text) return;
  try {
    await navigator.clipboard.writeText(text);
    message('action-status', success);
  } catch {
    message('action-status', failure, true);
  }
}

copyButton.addEventListener('click', () => copyText(exportText(), 'Copied Telegram links.',
  'Clipboard unavailable. Use Download .txt to export the links.'));

downloadButton.addEventListener('click', () => {
  const text = exportText();
  if (!text) return;
  const url = URL.createObjectURL(new Blob([text], { type: 'text/plain;charset=utf-8' }));
  const link = element('a');
  link.href = url;
  link.download = exportNames[view] + '-telegram-links.txt';
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
});
clearButton.addEventListener('click', () => {
  if (clearButton.disabled || clearButton.hidden) return;
  clearDialog.dataset.folder = view;
  byId('clear-description').textContent = view === 'temporary'
    ? 'Clear all entries from Temporary Folder for this session.'
    : 'Permanently clear all entries from ' + viewNames[view] + '.';
  clearDialog.returnValue = '';
  clearDialog.showModal();
});
clearDialog.addEventListener('close', () => {
  const folder = clearDialog.dataset.folder;
  if (clearDialog.returnValue !== 'clear' || changing || searching) return;
  if (folder === 'temporary') {
    temporaryRows.clear();
    temporaryLinks.clear();
    message('action-status', 'Temporary Folder cleared.');
    render();
    views.find(button => button.dataset.view === view).focus();
  } else if (folder in folderLabels) {
    changeEntry('/api/library/clear-folder', { folder, confirm: true }, () => {
      badgeRefreshes.delete(folder);
      return viewNames[folder] + ' cleared.';
    }, {});
  }
});
byId('check-connection').addEventListener('click', async () => {
  message('search-status');
  await loadLibrary();
});
setupAccountDialog(request, configured => {
  showConnection(configured);
  setPermissionCooldown(0);
  scanPosition = null;
  message('search-status', configured ? 'Telegram account connected.' : 'Signed out of TG Search.');
  render();
});
loadLibrary();


