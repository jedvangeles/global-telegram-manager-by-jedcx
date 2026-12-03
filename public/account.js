import { countryOptions, internationalPhone } from './country-dialing.js';

// the dialog steps are credentials, code, and a password if telegram asks
export function setupAccountDialog(request, onAccountChanged) {
  const id = name => document.getElementById(name);
  const openButton = id('reconfigure-account');
  const dialog = id('account-dialog');
  const form = id('account-form');
  const apiId = id('account-api-id');
  const hash = id('account-api-hash');
  const hashMask = id('account-hash-mask');
  const hashCount = id('account-hash-count');
  const country = id('account-country');
  const phone = id('account-phone');
  const code = id('account-code');
  const password = id('account-password');
  const submit = id('account-submit');
  const close = id('account-close');
  const signOut = id('account-sign-out');
  const signOutDialog = id('account-sign-out-dialog');
  const instructions = id('account-instructions');
  const feedback = id('account-feedback');
  const credentialFields = [apiId, hash, country, phone];
  for (const { region, flag, name, code } of countryOptions()) {
    const option = document.createElement('option');
    option.value = region;
    option.textContent = flag + ' ' + name + ' (+' + code + ')';
    option.defaultSelected = region === 'PH';
    country.append(option);
  }
  let attempt = '';
  let started = false;
  let stage = 'credentials';
  let busy = false;
  let revealTimer;
  let configured;

  function displayHash(latest = -1) {
    hashMask.textContent = [...hash.value].map((character, index) => index === latest ? character : '•').join('');
    hashCount.textContent = hash.value.length + '/32';
    hashMask.scrollLeft = hash.scrollLeft;
  }

  function maskHash() {
    clearTimeout(revealTimer);
    displayHash();
  }

  hash.addEventListener('input', event => {
    const caret = hash.selectionStart ?? hash.value.length;
    const filtered = hash.value.replace(/[^a-f0-9]/gi, '').slice(0, 32);
    const position = Math.min(filtered.length, hash.value.slice(0, caret).replace(/[^a-f0-9]/gi, '').length);
    if (filtered !== hash.value) {
      hash.value = filtered;
      hash.setSelectionRange(position, position);
    }
    clearTimeout(revealTimer);
    displayHash(event.inputType?.startsWith('insert') && position > 0 && filtered.length ? position - 1 : -1);
    revealTimer = setTimeout(maskHash, 850);
  });
  hash.addEventListener('blur', maskHash);
  hash.addEventListener('scroll', () => { hashMask.scrollLeft = hash.scrollLeft; });

  function showStage(next, delivery) {
    stage = next;
    const needsCredentials = stage === 'credentials';
    id('account-credentials').hidden = !needsCredentials;
    for (const field of credentialFields) field.disabled = !needsCredentials;
    signOut.hidden = !configured || !needsCredentials;
    id('account-code-field').hidden = code.disabled = stage !== 'code';
    id('account-password-field').hidden = password.disabled = stage !== 'password';
    submit.textContent = needsCredentials ? 'Send OTP' : 'Confirm';
    instructions.textContent = needsCredentials ? 'Enter the API credentials for the account you want to use.'
      : stage === 'password' ? 'Telegram requires your two-step verification password.'
      : stage === 'ready' ? 'Telegram verified the account. Confirm to switch accounts.'
      : delivery === 'email' ? 'Enter the code Telegram sent to your login email.'
      : delivery === 'app' ? 'Enter the code sent to your Telegram app.'
      : 'Enter the verification code Telegram sent.';
  }

  function message(text = '') {
    feedback.textContent = text;
  }

  function setBusy(value, activity) {
    busy = value;
    close.disabled = submit.disabled = signOut.disabled = value;
    submit.textContent = value ? activity : stage === 'credentials' ? 'Send OTP' : 'Confirm';
  }

  openButton.addEventListener('click', () => {
    attempt = crypto.randomUUID();
    started = false;
    configured = id('connection').dataset.ready === 'true';
    id('account-title').textContent = configured ? 'Reconfigure Account' : 'Configure Account';
    form.reset();
    maskHash();
    message();
    showStage('credentials');
    dialog.showModal();
    apiId.focus();
  });
  close.addEventListener('click', () => dialog.close());
  signOut.addEventListener('click', () => {
    if (busy || !configured) return;
    signOutDialog.returnValue = '';
    signOutDialog.showModal();
  });
  signOutDialog.addEventListener('close', async () => {
    if (busy || !configured || signOutDialog.returnValue !== 'sign-out') return;
    message();
    setBusy(true, 'Signing out…');
    try {
      await request('/api/account/reconfigure', { action: 'sign-out', attempt, confirm: true });
      attempt = '';
      dialog.close();
      onAccountChanged(false);
    } catch (error) {
      message(error.message);
    } finally {
      setBusy(false);
    }
  });
  dialog.addEventListener('cancel', event => {
    if (busy) event.preventDefault();
  });
  dialog.addEventListener('close', () => {
    if (attempt && started) {
      void request('/api/account/reconfigure', { action: 'cancel', attempt }).catch(() => {});
    }
    attempt = '';
    form.reset();
    maskHash();
    message();
    openButton.focus();
  });
  form.addEventListener('submit', async event => {
    event.preventDefault();
    if (busy) return;
    const sending = stage === 'credentials';
    const number = sending && internationalPhone(country.value, phone.value);
    if (sending && !number) {
      message('Choose your country code and enter a valid mobile number.');
      phone.focus();
      return;
    }
    const body = sending ? { action: 'start', attempt, apiId: apiId.value, apiHash: hash.value, phone: number }
      : { action: 'confirm', attempt, ...(stage === 'code' ? { code: code.value } : stage === 'password' ? { password: password.value } : {}) };
    started = true;
    if (!sending) code.value = password.value = '';
    maskHash();
    message();
    setBusy(true, sending ? 'Requesting OTP…' : 'Confirming…');
    try {
      const result = await request('/api/account/reconfigure', body);
      if (result.stage === 'connected') {
        attempt = '';
        dialog.close();
        onAccountChanged(true);
        return;
      }
      hash.value = code.value = password.value = '';
      maskHash();
      showStage(result.stage, result.delivery);
      if (stage === 'code') code.focus();
      if (stage === 'password') password.focus();
    } catch (error) {
      if (error.status === 410) showStage('credentials');
      message(error.message);
      if (stage === 'code') code.focus();
      if (stage === 'password') password.focus();
    } finally {
      setBusy(false);
    }
  });
}


