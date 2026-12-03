import { Api } from 'teleproto';
import { makeClient, TelegramProblem } from './telegram.mjs';
import { removeTelegramSession, saveTelegramSession } from './session-file.mjs';

// unfinished sign-ins expire here and stay in server memory -jedcx
const attemptLifetime = 10 * 60 * 1000;
const requestOptions = { timeout: 15000, maxRetryCount: 1 };
const attemptPattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

// the id, hash, and phone are checked before a telegram request is sent
function credentialsFrom(body) {
  const apiId = typeof body.apiId === 'string' && /^\d{1,10}$/.test(body.apiId) ? Number(body.apiId) : 0;
  const apiHash = typeof body.apiHash === 'string' ? body.apiHash.trim() : '';
  if (!apiId || apiId > 2147483647 || !/^[a-f0-9]{32}$/i.test(apiHash)) {
    throw new TelegramProblem('Enter a numeric API ID and a 32-character API hash.', 400);
  }
  const phone = typeof body.phone === 'string' ? body.phone.replace(/[\s()-]/g, '') : '';
  if (!/^\+[1-9]\d{6,14}$/.test(phone)) {
    throw new TelegramProblem('Enter your phone number with its international country code.', 400);
  }
  return { credentials: { apiId, apiHash }, phone };
}

function signInProblem(error) {
  if (error instanceof TelegramProblem) return error;
  const code = error?.errorMessage;
  if (Number.isSafeInteger(error?.seconds) && error.seconds > 0) {
    return new TelegramProblem('Telegram asked you to wait ' + error.seconds + ' seconds before retrying.', 429, error.seconds);
  }
  if (['API_ID_INVALID', 'API_ID_PUBLISHED_FLOOD'].includes(code)) {
    return new TelegramProblem('Telegram rejected the API ID or API hash. Check your app credentials.', 400);
  }
  if (['PHONE_NUMBER_INVALID', 'PHONE_NUMBER_BANNED'].includes(code)) {
    return new TelegramProblem('Telegram could not accept this phone number. Check the number and country code.', 400);
  }
  if (['PHONE_CODE_INVALID', 'PHONE_CODE_EMPTY'].includes(code)) {
    return new TelegramProblem('Telegram rejected the code. Enter the latest code and try again.', 400);
  }
  if (['PHONE_CODE_EXPIRED', 'PHONE_CODE_HASH_EMPTY', 'AUTH_RESTART'].includes(code)) {
    return new TelegramProblem('This sign-in attempt expired. Request a new code.', 410);
  }
  if (code === 'PASSWORD_HASH_INVALID') {
    return new TelegramProblem('Telegram rejected the two-step verification password.', 400);
  }
  return new TelegramProblem('Could not complete the Telegram sign-in. Check your connection and try again.', 502);
}

function invoke(attempt, request, signal) {
  return attempt.client.invoke(request, undefined, { ...requestOptions, abortSignal: signal });
}

export function createAccountConfiguration({
  clientFactory = makeClient, saveSession = saveTelegramSession, removeSession = removeTelegramSession,
} = {}) {
  let pending;
  let retryAt = 0;

  async function close(attempt = pending) {
    if (!attempt) return;
    clearTimeout(attempt.timer);
    if (pending === attempt) pending = undefined;
    attempt.controller.abort();
    await attempt.client.destroy().catch(() => {});
  }

  function rememberWait(error) {
    if (error.retryAfter) retryAt = Date.now() + error.retryAfter * 1000;
  }

  async function start(body, disconnected) {
    if (pending?.busy) throw new TelegramProblem('Wait for the current sign-in step to finish.', 409);
    const previous = pending;
    const { credentials, phone } = credentialsFrom(body);
    const client = clientFactory(credentials);
    const controller = new AbortController();
    const attempt = { id: body.attempt, credentials, phone, client, controller, busy: true };
    pending = attempt;
    attempt.timer = setTimeout(() => void close(attempt), attemptLifetime);
    attempt.timer.unref();
    const signal = AbortSignal.any([disconnected, controller.signal]);
    try {
      if (previous) await close(previous);
      signal.throwIfAborted();
      await client.connect();
      const sent = await invoke(attempt, new Api.auth.SendCode({
        phoneNumber: phone, ...credentials, settings: new Api.CodeSettings({}),
      }), signal);
      signal.throwIfAborted();
      if (sent instanceof Api.auth.SentCodeSuccess && sent.authorization instanceof Api.auth.Authorization) {
        attempt.stage = 'ready';
        return { stage: 'ready' };
      }
      if (!(sent instanceof Api.auth.SentCode) || sent.type instanceof Api.auth.SentCodeTypeSetUpEmailRequired) {
        throw new TelegramProblem('Telegram requires a different verification step. Use CONNECT-TELEGRAM.cmd for this account.', 400);
      }
      attempt.codeHash = sent.phoneCodeHash;
      attempt.email = sent.type instanceof Api.auth.SentCodeTypeEmailCode;
      attempt.stage = 'code';
      return { stage: 'code', delivery: attempt.email ? 'email' : sent.type instanceof Api.auth.SentCodeTypeApp ? 'app' : 'telegram' };
    } catch (error) {
      if (!signal.aborted && error?.errorMessage === 'SESSION_PASSWORD_NEEDED') {
        attempt.stage = 'password';
        return { stage: 'password' };
      }
      await close(attempt);
      const failure = signInProblem(error);
      rememberWait(failure);
      throw failure;
    } finally {
      attempt.busy = false;
    }
  }

  async function confirm(attempt, body, disconnected) {
    if (attempt.busy || !attempt.stage) throw new TelegramProblem('Wait for the current sign-in step to finish.', 409);
    attempt.busy = true;
    const signal = AbortSignal.any([disconnected, attempt.controller.signal]);
    try {
      signal.throwIfAborted();
      if (attempt.stage === 'code') {
        const code = typeof body.code === 'string' ? body.code.trim() : '';
        if (!code || code.length > 120) throw new TelegramProblem('Enter the verification code Telegram sent.', 400);
        try {
          const result = await invoke(attempt, new Api.auth.SignIn({
            phoneNumber: attempt.phone,
            phoneCodeHash: attempt.codeHash,
            ...(attempt.email ? { emailVerification: new Api.EmailVerificationCode({ code }) } : { phoneCode: code }),
          }), signal);
          if (!(result instanceof Api.auth.Authorization)) {
            throw new TelegramProblem('This phone number needs an existing Telegram account.', 410);
          }
        } catch (error) {
          if (error?.errorMessage !== 'SESSION_PASSWORD_NEEDED') throw error;
          attempt.stage = 'password';
          return { stage: 'password' };
        }
        attempt.stage = 'ready';
      } else if (attempt.stage === 'password') {
        const password = typeof body.password === 'string' ? body.password : '';
        if (!password || password.length > 512) throw new TelegramProblem('Enter your two-step verification password.', 400);
        let telegramError;
        try {
          const user = await attempt.client.signInWithPassword(attempt.credentials, {
            password: async () => {
              signal.throwIfAborted();
              return password;
            },
            onError: async error => {
              telegramError = error;
              return true;
            },
          });
          if (!user) throw new TelegramProblem('Telegram could not verify this account.', 400);
        } catch (error) {
          throw telegramError ?? error;
        }
        attempt.stage = 'ready';
      }
      signal.throwIfAborted();
      const session = attempt.client.session.save();
      if (!session) throw new TelegramProblem('Telegram returned an empty session. Close and try again.', 410);
      try {
        await saveSession({ ...attempt.credentials, session }, { signal });
      } catch (error) {
        if (signal.aborted) throw error;
        throw new TelegramProblem('Telegram verified the account, but the app could not save the new login. Check access to the .data folder.', 500);
      }
      await close(attempt);
      return { stage: 'connected' };
    } catch (error) {
      const failure = signInProblem(error);
      rememberWait(failure);
      if (failure.status === 410 || signal.aborted) await close(attempt);
      throw failure;
    } finally {
      attempt.busy = false;
    }
  }

  return {
    close,
    async handle(body, disconnected) {
      if (typeof body.attempt !== 'string' || !attemptPattern.test(body.attempt) ||
          !['start', 'confirm', 'cancel', 'sign-out'].includes(body.action)) {
        throw new TelegramProblem('Open the sign-in dialog and try again.', 400);
      }
      if (body.action === 'cancel') {
        if (pending?.id === body.attempt && !pending.busy) await close();
        return { stage: 'closed' };
      }
      if (body.action === 'sign-out') {
        if (body.confirm !== true) throw new TelegramProblem('Confirm to sign out of TG Search.', 400);
        if (pending?.busy) throw new TelegramProblem('Wait for the current sign-in step to finish.', 409);
        await close();
        disconnected.throwIfAborted();
        try {
          await removeSession();
        } catch {
          throw new TelegramProblem('Could not remove the local login. Check access to the .data folder.', 500);
        }
        return { stage: 'signed-out' };
      }
      const seconds = Math.ceil((retryAt - Date.now()) / 1000);
      if (seconds > 0) throw new TelegramProblem('Telegram asked you to wait ' + seconds + ' seconds before retrying.', 429, seconds);
      if (body.action === 'start') return start(body, disconnected);
      if (pending?.id !== body.attempt) throw new TelegramProblem('This sign-in attempt expired. Request a new code.', 410);
      return confirm(pending, body, disconnected);
    },
  };
}


