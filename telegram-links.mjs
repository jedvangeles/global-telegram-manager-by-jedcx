import { createHash } from 'node:crypto';
import { Api } from 'teleproto';

export const usernamePattern = /^[a-z0-9_]{1,64}$/i;
const positiveId = /^[1-9]\d{0,18}$/;
const shareCode = /^[a-z0-9_-]{1,160}$/i;
const domainPattern = /^(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog|[a-z0-9_]+\.t\.me)$/i;
const aliases = /^(?:https?:\/\/)?(?:www\.)?(?:t\.me|telegram\.me|telegram\.dog|[a-z0-9_]+\.t\.me)(?=\/|$)/i;
const historyLimit = 50;
const scanPageSize = 100;
const scanPageLimit = 10;
const scanResultLimit = 1500;

function messageId(value) {
  return positiveId.test(value ?? '') && Number(value) <= 2147483647 ? Number(value) : null;
}

// get one format for telegram urls and keep invite codes case sensitive
export function parseTelegramLink(input) {
  let value = input.trim();
  if (!value || value.length > 2048 || /\s/.test(value)) return null;
  if (/^tg:\/\//i.test(value)) {
    const deepLink = URL.parse(value);
    const params = deepLink?.searchParams;
    if (!params || deepLink.username || deepLink.password || deepLink.port) return null;
    const action = deepLink.hostname;
    if (action === 'addlist') value = 'https://t.me/addlist/' + encodeURIComponent(params.get('slug') ?? '');
    else if (action === 'join') value = 'https://t.me/+' + encodeURIComponent(params.get('invite') ?? '');
    else if (action === 'resolve' || action === 'privatepost') {
      const path = action === 'resolve'
        ? encodeURIComponent(params.get('domain') ?? '')
        : 'c/' + encodeURIComponent(params.get('channel') ?? '');
      const post = params.get('post');
      for (const key of ['domain', 'channel', 'post']) params.delete(key);
      value = 'https://t.me/' + path + (post ? '/' + encodeURIComponent(post) : '') +
        (params.size ? '?' + params.toString() : '');
    } else return null;
  }
  const url = URL.parse(/^https?:\/\//i.test(value) ? value : 'https://' + value);
  if (!url || !domainPattern.test(url.hostname) || url.username || url.password || url.port) return null;
  const host = url.hostname.replace(/^www\./, '');
  const paths = url.pathname.replace(/\/+$/, '').split('/').slice(1);
  if (host.endsWith('.t.me') && host !== 't.me') paths.unshift(host.slice(0, -5));
  if (paths[0] === 's' && paths.length > 1) paths.shift();
  const [first, second, ...rest] = paths;
  if (!first) return null;
  const canonical = 'https://t.me/';
  url.searchParams.sort();
  if (first === 'addlist') {
    return shareCode.test(second ?? '') && !rest.length
      ? { kind: 'folder', code: second, url: canonical + 'addlist/' + second } : null;
  }
  const inviteCode = first === 'joinchat' && !rest.length ? second : first.startsWith('+') && !second ? first.slice(1) : null;
  if (inviteCode && shareCode.test(inviteCode)) {
    return { kind: 'invite', code: inviteCode, url: canonical + '+' + inviteCode };
  }
  if (first === 'joinchat' || first.startsWith('+')) return null;
  const privateChat = first === 'c';
  if (privateChat || usernamePattern.test(first) && !['addlist', 'joinchat', 'share', 'addstickers', 'addemoji', 'proxy', 'socks', 'login', 'invoice'].includes(first.toLowerCase())) {
    const ids = privateChat ? rest : paths.slice(1);
    const post = messageId(ids.at(-1));
    const comment = messageId(url.searchParams.get('comment'));
    if ((!privateChat || positiveId.test(second ?? '') && ids.length) &&
        ids.length <= 2 && ids.every(id => messageId(id) !== null)) {
      const pathname = privateChat ? paths.join('/') : [first.toLowerCase(), ...ids].join('/');
      return {
        kind: privateChat ? 'private' : post ? 'post' : 'chat',
        username: privateChat ? null : first.toLowerCase(),
        channel: privateChat ? second : null,
        post, comment,
        url: canonical + pathname + url.search,
      };
    }
  }
  if (privateChat) return null;
  return { kind: 'other', url: canonical + paths.join('/') + url.search };
}

export function isLinkQuery(query) {
  return aliases.test(query) || /^(?:https?:\/\/|tg:\/\/)/i.test(query);
}

export function peerId(peer) {
  if (peer instanceof Api.PeerChannel) return 'channel:' + peer.channelId;
  if (peer instanceof Api.PeerChat) return 'chat:' + peer.chatId;
  if (peer instanceof Api.PeerUser) return 'user:' + peer.userId;
}

export function audience(count) {
  return Number.isSafeInteger(count) && count > 0 ? count : null;
}

export function hasPostingPermissions(info) {
  return [info?.text, info?.photo, info?.video].some(state => state === 'allowed' || state === 'blocked');
}

// these are group defaults. a bot can still limit a new member
export function groupPermissions(entity, publicLink) {
  const info = {};
  if (entity instanceof Api.Channel && publicLink) {
    if (entity.joinRequest) info.joinMethod = 'approval';
    else if (!entity.min) info.joinMethod = 'open';
  }
  if (entity instanceof Api.Channel) {
    const stars = audience(Number(entity.sendPaidMessagesStars));
    if (stars !== null) info.stars = stars;
    else if (!entity.min) info.stars = 0;
  }
  const rights = entity.defaultBannedRights;
  if (entity.gigagroup || rights?.sendMessages) {
    Object.assign(info, { text: 'blocked', photo: 'blocked', video: 'blocked' });
  } else if (rights) {
    info.text = rights.sendPlain ? 'blocked' : 'allowed';
    info.photo = rights.sendMedia || rights.sendPhotos ? 'blocked' : 'allowed';
    info.video = rights.sendMedia || rights.sendVideos ? 'blocked' : 'allowed';
  }
  return info;
}

export function mentionsVerificationGate(about) {
  const gate = /\b(?:captcha|verif(?:y|ication|ying)\b[^.!?\n]{0,28}\bbot|bot\b[^.!?\n]{0,28}\bverif\w*)\b/i;
  const beforeChat = /\b(?:before|until)\b[^.!?\n]{0,48}\b(?:chat(?:ting)?|speak(?:ing)?|post(?:ing)?|writ(?:e|ing)|send(?:ing)?\s+(?:a\s+)?messages?)\b/i;
  const afterGate = /\b(?:muted|(?:cannot|can[’']t|can\s+only)\s+(?:chat|post|send\s+messages?))\b[^.!?\n]{0,45}\b(?:until|after)\b/i;
  const required = /\b(?:must|required|need to|complete|pass|solve|answer|verify)\b/i;
  const negation = /\b(?:no|without)\s+(?:a\s+)?(?:captcha|verification|bot)|\b(?:optional|not required|no longer required|(?:do not|don't)\s+(?:need|have)\s+to)\b/i;
  return about.split(/[.!?\n]+/).some(part => {
    if (negation.test(part)) return false;
    const before = beforeChat.exec(part);
    const after = afterGate.exec(part);
    const prerequisite = before && part.slice(0, before.index);
    return Boolean(prerequisite && gate.test(prerequisite) && required.test(prerequisite) ||
      after && gate.test(part.slice(after.index + after[0].length)));
  });
}

export function entityMatch(entity, includePrivate = false) {
  const channel = entity instanceof Api.Channel || entity instanceof Api.ChannelForbidden;
  const chat = entity instanceof Api.Chat || entity instanceof Api.ChatForbidden;
  if (!(channel || chat || entity instanceof Api.User) || entity.deleted) return null;
  const username = entity.username || entity.usernames?.find(name => name.active)?.username || '';
  if (!usernamePattern.test(username) && !(includePrivate && (channel || chat))) return null;
  const id = (channel ? 'channel:' : chat ? 'chat:' : 'user:') + entity.id;
  const type = channel
    ? ((entity.megagroup || entity.gigagroup) && !entity.broadcast ? 'group' : 'channel')
    : chat ? 'group' : entity.bot ? 'bot' : 'other';
  const title = channel || chat ? entity.title : [entity.firstName, entity.lastName].filter(Boolean).join(' ');
  const row = { id, title: title || '@' + username, username, type, members: audience(entity.participantsCount) };
  return { entity, row };
}

export function matchesForPeers(response, peers, includePrivate = false) {
  const entities = new Map();
  for (const entity of [...(response.chats ?? []), ...(response.users ?? [])]) {
    const match = entityMatch(entity, includePrivate);
    if (match) entities.set(match.row.id, match);
  }
  const matches = new Map();
  for (const peer of peers) {
    const key = peerId(peer);
    if (entities.has(key)) matches.set(key, entities.get(key));
  }
  return [...matches.values()];
}

export function linksInMessage(message) {
  const found = new Map();
  const text = message.message || '';
  function add(value) {
    const parsed = parseTelegramLink(value);
    if (parsed) found.set(parsed.url, parsed);
  }
  for (const entity of message.entities ?? []) {
    if (entity instanceof Api.MessageEntityTextUrl) add(entity.url);
    if (entity instanceof Api.MessageEntityUrl) add(text.slice(entity.offset, entity.offset + entity.length));
    if (entity instanceof Api.MessageEntityMention) {
      const handle = text.slice(entity.offset, entity.offset + entity.length).slice(1);
      if (usernamePattern.test(handle)) add('t.me/' + handle);
    }
  }
  const linkText = /(?:(?:https?:\/\/)?(?:[a-z0-9_]+\.)?(?:t\.me|telegram\.me|telegram\.dog)\/|tg:\/\/)[^\s<>"'\x60)\]}]+/gi;
  for (const match of text.matchAll(linkText)) {
    const before = text[match.index - 1] || '';
    if (/[a-z\d_.\-/]/i.test(before)) continue;
    add(match[0].replace(/[.,;:!?]+$/, ''));
  }
  for (const buttons of message.replyMarkup?.rows ?? []) {
    for (const button of buttons.buttons) {
      const url = button.type?.url ?? button.url;
      if (typeof url === 'string') add(url);
    }
  }
  return [...found.values()];
}

function inputPeer(entity) {
  if (entity instanceof Api.Channel && entity.accessHash != null && !entity.min) {
    return new Api.InputPeerChannel({ channelId: entity.id, accessHash: entity.accessHash });
  }
  if (entity instanceof Api.Chat) return new Api.InputPeerChat({ chatId: entity.id });
}

function linkRow(target, details = {}) {
  const title = target.username ? '@' + target.username : target.kind === 'folder' ? 'Telegram folder link'
    : target.kind === 'invite' ? 'Telegram invite link' : 'Telegram link';
  return {
    title, username: '', type: 'other', members: null,
    ...details, id: 'link:' + createHash('sha256').update(target.url).digest('hex'), link: target.url,
  };
}

function invitePreview(target, invite) {
  const type = invite.broadcast || invite.channel && !invite.megagroup ? 'channel' : 'group';
  const row = linkRow(target, { title: invite.title || 'Telegram invite link', type, members: audience(invite.participantsCount) });
  return { row };
}

const accessErrors = new Set(['CHANNEL_PRIVATE', 'CHANNEL_INVALID', 'CHAT_ID_INVALID', 'MSG_ID_INVALID', 'TOPIC_ID_INVALID', 'PEER_ID_INVALID', 'MESSAGE_ID_INVALID', 'CHAT_ADMIN_REQUIRED', 'USERNAME_NOT_OCCUPIED', 'USERNAME_INVALID']);

async function resolveChat(target, invoke, findPrivatePeer) {
  if (target.kind === 'invite') {
    const invite = await invoke(new Api.messages.CheckChatInvite({ hash: target.code }));
    const source = entityMatch(invite.chat, true);
    if (source && !source.row.username) source.row.link = target.url;
    return {
      source, invite,
      peer: invite instanceof Api.ChatInviteAlready ? inputPeer(source?.entity) : null,
    };
  }
  if (target.kind === 'private') return { peer: await findPrivatePeer(BigInt(target.channel)) };
  if (target.username) {
    const resolved = await invoke(new Api.contacts.ResolveUsername({ username: target.username }));
    const [source] = matchesForPeers(resolved, [resolved.peer]);
    return { source, peer: inputPeer(source?.entity) };
  }
  return {};
}

export async function identifyTelegramLink(target, invoke) {
  const { source, invite } = await resolveChat(target, invoke);
  if (!source && invite) return { ...invitePreview(target, invite), invite };
  return source;
}

function readHistory(peer, offsetId, limit) {
  return new Api.messages.GetHistory({ peer, offsetId, offsetDate: 0, addOffset: 0, limit, maxId: 0, minId: 0, hash: 0n });
}

export async function scanTelegramHistory(target, invoke, findPrivatePeer, cursor, signal) {
  const { peer, source } = await resolveChat(target, invoke, findPrivatePeer);
  if (!peer) {
    const notice = source && (source.row.type === 'bot' || source.row.type === 'other')
      ? 'Enter a Telegram group or channel. Profiles and bots have no public chat history.'
      : 'Telegram did not give your account access to this chat history.';
    return { matches: [], scanned: 0, nextCursor: null, notice };
  }

  const links = new Map();
  let scanned = 0;
  let offset = cursor;
  function finish(nextCursor, notice = '') {
    return {
      matches: [...links.values()].map(target => ({ row: linkRow(target), target })),
      scanned, nextCursor, notice,
    };
  }

  for (let page = 0; page < scanPageLimit; page++) {
    if (signal.aborted) return finish(offset || null, 'The scan reached its time limit.');
    let response;
    try {
      response = await invoke(readHistory(peer, offset, scanPageSize), signal);
    } catch (error) {
      if (accessErrors.has(error.errorMessage)) return finish(null, 'Telegram did not give your account access to this chat history.');
      if (signal.aborted) return finish(offset || null, 'The scan reached its time limit.');
      if (scanned && Number.isSafeInteger(error.seconds) && error.seconds > 0) {
        return { ...finish(offset), retryAfter: error.seconds };
      }
      throw error;
    }

    const older = (response.messages ?? []).filter(message =>
      Number.isInteger(message.id) && message.id > 0 && (!offset || message.id < offset))
      .sort((a, b) => b.id - a.id);
    if (!older.length) return finish(null);
    for (const message of older) {
      const found = message instanceof Api.Message ? linksInMessage(message) : [];
      const fresh = found.filter(target => !links.has(target.url));
      if (links.size && links.size + fresh.length > scanResultLimit) return finish(offset);
      for (const target of fresh) links.set(target.url, target);
      offset = message.id;
      if (message instanceof Api.Message) scanned++;
    }
  }
  return finish(offset);
}

export async function inspectTelegramLink(target, invoke, findPrivatePeer) {
  if (target.kind === 'folder') {
    const folder = await invoke(new Api.chatlists.CheckChatlistInvite({ slug: target.code }));
    const peers = folder.peers ?? [...folder.alreadyPeers, ...folder.missingPeers];
    const matches = matchesForPeers(folder, peers, true);
    const hidden = matches.filter(({ row }) => !row.username).length;
    const notices = [];
    if (hidden) notices.push('Telegram did not provide individual links for ' + hidden + ' private ' + (hidden === 1 ? 'chat.' : 'chats.'));
    if (matches.length < new Set(peers.map(peerId)).size) notices.push('Some folder entries were unavailable.');
    return { matches, notice: notices.join(' ') };
  }

  const { source, peer, invite } = await resolveChat(target, invoke, findPrivatePeer);
  let notice = '';
  if (target.kind === 'invite') {
    if (!source) {
      return { matches: [invitePreview(target, invite)],
        notice: 'Telegram returned an invite preview. Chat history is available for chats your account can access.' };
    }
    if (!peer) notice = 'Telegram returned an invite preview. Chat history is available for chats your account can access.';
  } else if (target.kind === 'private' && !peer) {
    return { matches: [{ row: linkRow(target) }], notice: 'This message requires access to the private chat on your Telegram account.' };
  }

  const matches = new Map();
  function add(match) {
    if (match) matches.set(match.row.id, match);
  }
  add(source);
  if (!peer) {
    if (!source) add({ row: linkRow(target) });
    return { matches: [...matches.values()], notice };
  }

  function getMessages(messagePeer, id) {
    const ids = [new Api.InputMessageID({ id })];
    return invoke(messagePeer instanceof Api.InputPeerChat
      ? new Api.messages.GetMessages({ id: ids })
      : new Api.channels.GetMessages({ channel: messagePeer, id: ids }));
  }

  let result;
  try {
    if (target.post && target.comment && !(source?.row.type === 'group')) {
      const discussion = await invoke(new Api.messages.GetDiscussionMessage({ peer, msgId: target.post }));
      const targetPeer = discussion.messages.at(-1)?.peerId;
      [result] = matchesForPeers(discussion, targetPeer ? [targetPeer] : [], true);
      add(result);
      const discussionPeer = result && inputPeer(result.entity);
      result = discussionPeer ? await getMessages(discussionPeer, target.comment) : null;
    } else if (target.post) {
      result = await getMessages(peer, target.comment || target.post);
    } else {
      result = await invoke(readHistory(peer, 0, historyLimit));
    }
  } catch (error) {
    if (!accessErrors.has(error.errorMessage)) throw error;
    notice = 'Telegram did not give your account access to the linked messages.';
  }

  if (!source && target.kind === 'private') {
    const entity = result?.chats?.find(chat => String(chat.id) === target.channel);
    const match = entityMatch(entity, true);
    if (match?.row.username) add(match);
    else add({ row: linkRow(target, match?.row), entity: match?.entity });
  }
  const messages = (result?.messages ?? []).filter(message => message instanceof Api.Message);
  if (target.post && !messages.length && !notice) notice = 'Telegram did not return the specified message.';
  const knownUrls = new Set([...matches.values()].flatMap(({ row }) => [row.link, row.username && 'https://t.me/' + row.username.toLowerCase()]));
  for (const message of messages) {
    for (const found of linksInMessage(message)) {
      if (!knownUrls.has(found.url)) {
        if (matches.size >= 1500) {
          return { matches: [...matches.values()], notice: [notice, 'Showing the first 1,500 entries from this scan.'].filter(Boolean).join(' ') };
        }
        add({ row: linkRow(found), target: found });
        knownUrls.add(found.url);
      }
    }
  }
  return { matches: [...matches.values()], notice };
}


