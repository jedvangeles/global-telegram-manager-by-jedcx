import { createInterface } from 'node:readline/promises';
import { Writable } from 'node:stream';
import { makeClient } from './telegram.mjs';
import { saveTelegramSession } from './session-file.mjs';

let muted = false;
const terminalOutput = new Writable({
  write(chunk, encoding, done) {
    if (muted) done();
    else process.stdout.write(chunk, encoding, done);
  },
});
const terminal = createInterface({ input: process.stdin, output: terminalOutput, terminal: true, historySize: 0 });
const canceled = new AbortController();
terminal.on('SIGINT', () => canceled.abort());

// hide secrets while they are typed and keep them out of prompt history
async function prompt(label, secret = false, expectedLength) {
  if (!secret) return terminal.question(label, { signal: canceled.signal });
  let previousWidth = 0;
  function showProgress(_character, key) {
    if (key?.name === 'return' || key?.name === 'enter') return;
    const length = terminal.line.length;
    const marker = '*'.repeat(Math.min(length, expectedLength));
    const status = label + marker + ` (${length}/${expectedLength})`;
    process.stdout.write('\r' + status.padEnd(previousWidth));
    previousWidth = status.length;
  }

  if (expectedLength) {
    showProgress();
    process.stdin.on('keypress', showProgress);
  } else {
    process.stdout.write(label);
  }
  muted = true;
  try {
    return await terminal.question('', { signal: canceled.signal });
  } finally {
    if (expectedLength) process.stdin.off('keypress', showProgress);
    muted = false;
    process.stdout.write('\n');
  }
}

let client;
let signInError;
try {
  console.log('Telegram Global Search · Connect account');
  console.log('Get your API ID and API hash from https://my.telegram.org/apps.');
  const apiId = Number((await prompt('API ID: ')).trim());
  const apiHash = (await prompt('API hash: ', true, 32)).trim();
  if (!Number.isSafeInteger(apiId) || apiId < 1 || apiId > 2147483647 || !/^[a-f0-9]{32}$/i.test(apiHash)) {
    throw new Error('Enter the numeric API ID and 32-character API hash from Telegram.');
  }
  const phoneNumber = (await prompt('Telegram phone number, including +country code: ')).replace(/[\s()-]/g, '');
  if (!/^\+[1-9]\d{6,14}$/.test(phoneNumber)) throw new Error('Use your phone number in international format.');
  client = makeClient({ apiId, apiHash });
  await client.start({
    phoneNumber,
    phoneCode: sentInApp => prompt(sentInApp ? 'Code sent in Telegram: ' : 'Code from Telegram: ', true),
    password: () => prompt('Telegram two-step verification password: ', true),
    emailAddress: () => prompt('Email address requested by Telegram: ', true),
    emailVerification: async () => ({ code: (await prompt('Email verification code: ', true)).trim() }),
    onError: async error => {
      signInError = error;
      return true;
    },
  });
  await saveTelegramSession({ apiId, apiHash, session: client.session.save() }, { signal: canceled.signal });
  console.log('Telegram is connected. Open or refresh the app to search.');
} catch (error) {
  const failure = signInError || error;
  const code = failure.errorMessage;
  const safeMessages = new Set(['Enter the numeric API ID and 32-character API hash from Telegram.', 'Use your phone number in international format.']);
  if (canceled.signal.aborted) console.error('Sign-in canceled.');
  else if (safeMessages.has(failure.message)) console.error(failure.message);
  else if (code === 'PHONE_CODE_INVALID' || code === 'PHONE_CODE_EXPIRED') console.error('Telegram rejected the code. Run the setup again and enter the newest code.');
  else if (code === 'PASSWORD_HASH_INVALID') console.error('Telegram rejected the two-step verification password.');
  else if (code === 'API_ID_INVALID' || code === 'API_ID_PUBLISHED_FLOOD') console.error('Telegram rejected the API ID or hash. Check the values in API development tools.');
  else if (Number.isInteger(failure.seconds)) console.error('Telegram asked you to wait ' + failure.seconds + ' seconds before retrying.');
  else console.error('Could not connect. Check your credentials, network, and Telegram sign-in messages.');
  process.exitCode = 1;
} finally {
  terminal.close();
  await client?.destroy().catch(() => {});
}


