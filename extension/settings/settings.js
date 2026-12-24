import { readLanguage, useLanguage, t, label } from '../localization.js';
import { preference, supported } from '../interface-language.js';
import { MessageType } from '../background/messages.js';
import { isEligibleFallbackProfile, providerNames, setupState } from '../background/profile-store.js';

const firstForm = document.getElementById('first-profile');
const firstControls = document.getElementById('first-controls');
const firstProvider = document.getElementById('first-provider');
const firstKey = document.getElementById('first-key');
const advanced = document.getElementById('advanced');
const destinations = {
  exa: {
    account: 'https://dashboard.exa.ai/',
    key: 'https://dashboard.exa.ai/onboarding-guest?redirect=%2Fapi-keys',
    pricing: 'https://exa.ai/pricing/',
  },
  linkup: {
    account: 'https://app.linkup.so/sign-up',
    key: 'https://app.linkup.so/',
    pricing: 'https://www.linkup.so/pricing',
  },
};

const addForm = document.getElementById('add-profile');
const manageForm = document.getElementById('manage-profile');
const addControls = document.getElementById('add-controls');
const manageControls = document.getElementById('manage-controls');
const profileName = document.getElementById('profile-name');
const profileProvider = document.getElementById('profile-provider');
const profileSelect = document.getElementById('profiles');
const activeProfile = document.getElementById('active-profile');
const activateButton = document.getElementById('activate-profile');
const apiKey = document.getElementById('api-key');
const apiKeyLabel = document.getElementById('api-key-label');
const keyStatus = document.getElementById('key-status');
const saveKeyButton = document.getElementById('save-key');
const deleteKeyButton = document.getElementById('delete-key');
const fallbackForm = document.getElementById('automatic-fallback');
const fallbackControls = document.getElementById('fallback-controls');
const fallbackEnabled = document.getElementById('fallback-enabled');
const fallbackProvider = document.getElementById('fallback-provider');
const status = document.getElementById('status');

let profiles = [];
let selectedId = null;
let automaticFallback;
let busy = false;
let loaded = false;

function updateProvider() {
  const links = destinations[firstProvider.value];
  const name = providerNames.get(firstProvider.value);
  const account = document.getElementById('account-link');
  const key = document.getElementById('key-link');
  const pricing = document.getElementById('price-link');
  account.href = links.account;
  label(account, 'account', {name});
  key.href = links.key;
  label(key, firstProvider.value === 'exa' ? 'exaKeys' : 'dashboard');
  pricing.href = links.pricing;
  label(pricing, 'pricing', {name});
  label(document.getElementById('first-label'), 'apiLabel', {name});
}

const selector = document.getElementById('interface-language');
const retry = document.getElementById('interface-retry');
const notice = document.getElementById('interface-status');
let confirmed = await readLanguage();
selector.value = confirmed;
await useLanguage(confirmed, document);
let pending = false, attempted, currentStatus;
function feedback(key, values) {
  currentStatus = {key, values};
  if (key) label(status, key, values);
  else status.textContent = '';
}

async function changeLanguage(code) {
  if (pending || !supported(code)) {
    selector.value = attempted ?? confirmed;
    return;
  }
  attempted = code;
  pending = true;
  try {
    await chrome.storage.local.set({ [preference]: code });
  } catch {
    selector.value = confirmed;
    label(notice, 'interfaceError');
    retry.hidden = false;
    pending = false;
    return;
  }
  confirmed = code;
  selector.value = code;
  await useLanguage(code, document);
  updateProvider();
  if (loaded) renderProfile();
  const placeholder = fallbackProvider.options?.[0];
  if (placeholder) label(placeholder, 'alternative');
  if (currentStatus?.key) feedback(currentStatus.key, currentStatus.values);
  label(notice, 'interfaceSaved');
  if (document.activeElement === retry) selector.focus();
  retry.hidden = true;
  pending = false;
}

selector.disabled = false;
selector.addEventListener('change', () => changeLanguage(selector.value));
retry.addEventListener('click', () => changeLanguage(attempted));

firstProvider.value = 'exa';
updateProvider();
firstProvider.addEventListener('change', () => { firstKey.value = ''; updateProvider(); });
advanced.addEventListener('toggle', () => {
  if (advanced.open) firstKey.value = '';
  else apiKey.value = '';
});

async function request(message) {
  const response = await chrome.runtime.sendMessage(message);
  if (!response?.ok) throw new Error('Settings request failed.');
  return response;
}

const guidance = document.getElementById('profile-guidance');
const nextSteps = {
  'key-and-select': 'keySelect',
  select: 'chooseProfile',
  'missing-key': 'activeKey',
  unsupported: 'addOrActivate',
};

const profileList = document.getElementById('profile-list');
const toggleAdd = document.getElementById('toggle-add');

function showEditor(form) {
  addForm.hidden = form !== addForm;
  manageForm.hidden = form !== manageForm;
  toggleAdd.setAttribute('aria-expanded', String(!addForm.hidden));
  apiKey.value = '';
}

toggleAdd.addEventListener('click', () => {
  if (busy) return;
  showEditor(addForm.hidden ? addForm : null);
  renderProfile();
  if (!addForm.hidden) profileName.focus();
});

function profileRow(profile) {
  const row = document.createElement('div');
  row.className = 'profile-row';
  row.setAttribute('role', 'group');
  row.setAttribute('aria-label', profile.displayName);
  const name = providerNames.get(profile.providerId);
  const icon = document.createElement('span');
  icon.className = 'initial';
  icon.textContent = name?.[0] ?? '?';
  icon.setAttribute('aria-hidden', 'true');
  const info = document.createElement('div');
  const title = document.createElement('strong');
  title.dir = 'auto';
  title.textContent = profile.displayName;
  const description = document.createElement('small');
  description.textContent = (name && name !== profile.displayName ? name + ' · ' : '')
    + t(profile.hasApiKey ? 'localKey' : 'noKey');
  info.append(title, description);
  const active = profile.id === selectedId;
  const state = document.createElement(active ? 'span' : 'button');
  label(state, active ? 'activeNow' : 'makeActive');
  if (active) state.className = 'active';
  else state.addEventListener('click', async () => {
    if (busy) return;
    await activateProfile(profile.id);
    status.focus();
  });
  const manage = document.createElement('button');
  label(manage, 'manageOne');
  manage.setAttribute('aria-controls', 'manage-profile');
  const editing = !manageForm.hidden && profileSelect.value === profile.id;
  manage.setAttribute('aria-expanded', String(editing));
  manage.addEventListener('click', () => {
    if (busy) return;
    if (manage.getAttribute('aria-expanded') === 'true') {
      showEditor(null);
      manage.setAttribute('aria-expanded', 'false');
      return;
    }
    showEditor(manageForm);
    profileSelect.value = profile.id;
    renderProfile();
    apiKey.focus();
  });
  row.append(icon, info, state, manage);
  return row;
}

function renderProfile() {
  profileList.replaceChildren(...profiles.map(profileRow));
  const step = nextSteps[setupState(profiles, selectedId)];
  if (step) label(guidance, step);
  else guidance.textContent = '';
  guidance.hidden = !guidance.textContent;
  const profile = profiles.find(entry => entry.id === profileSelect.value);
  const active = profiles.find(entry => entry.id === selectedId);
  label(activeProfile, active ? 'active' : 'noProfile', { name: active?.displayName });
  label(keyStatus, profile?.hasApiKey ? 'savedKey' : 'noKey');
  const name = providerNames.get(profile?.providerId);
  label(apiKeyLabel, name ? 'apiLabel' : 'genericKey', { name });
  label(saveKeyButton, profile?.hasApiKey ? 'replaceKey' : 'saveKey');
  activateButton.disabled = !profile || profile.id === selectedId;
  deleteKeyButton.disabled = !profile?.hasApiKey;
}

function renderProfiles(preferredId) {
  firstForm.hidden = profiles.length !== 0;
  showEditor(preferredId ? manageForm : null);
  advanced.hidden = false;
  advanced.open = profiles.length !== 0;
  const options = profiles.map(profile => {
    const option = new Option(profile.displayName, profile.id);
    option.dir = 'auto';
    return option;
  });
  profileSelect.replaceChildren(...options);
  const profile = profiles.find(entry => entry.id === preferredId)
    ?? profiles.find(entry => entry.id === selectedId)
    ?? profiles[0];
  profileSelect.value = profile?.id ?? '';
  renderProfile();
  renderFallback();
}

function renderFallback() {
  if (!automaticFallback) return;
  const primary = profiles.find(entry => entry.id === selectedId);
  const alternatives = profiles.filter(profile => isEligibleFallbackProfile(profile, primary?.providerId));
  fallbackProvider.replaceChildren(
    new Option(t('alternative'), ''),
    ...alternatives.map(profile => {
      const name = providerNames.get(profile.providerId);
      return new Option(profile.displayName === name ? name : profile.displayName + ' (' + name + ')', profile.id);
    }),
  );
  fallbackProvider.value = alternatives.some(profile => profile.id === automaticFallback.profileId)
    ? automaticFallback.profileId
    : '';
  fallbackEnabled.checked = automaticFallback.enabled;
}

async function runOperation(operation, successMessage, failureMessage) {
  if (busy) return;
  const previous = document.activeElement;
  busy = true;
  firstControls.disabled = true;
  addControls.disabled = true;
  manageControls.disabled = true;
  fallbackControls.disabled = true;
  feedback('');
  try {
    await operation();
    if (successMessage) feedback(successMessage);
  } catch {
    feedback(failureMessage);
  } finally {
    busy = false;
    firstControls.disabled = !loaded || profiles.length !== 0;
    addControls.disabled = !loaded;
    manageControls.disabled = !loaded || profiles.length === 0;
    fallbackControls.disabled = !loaded || !automaticFallback;
    // Disabling a fieldset can drop keyboard focus to the document body.
    // Leave focus alone if the user has moved on while the request ran.
    if (previous && previous !== document.body && document.activeElement === document.body) {
      if (previous.disabled && (previous === deleteKeyButton || previous === activateButton)) {
        apiKey.focus();
      } else {
        previous.focus();
        if (document.activeElement === document.body) status.focus();
      }
    }
  }
}

profileSelect.addEventListener('change', () => {
  apiKey.value = '';
  renderProfile();
});

addForm.addEventListener('submit', async event => {
  event.preventDefault();
  const displayName = profileName.value.trim();
  if (!displayName) {
    feedback('enterName');
    return;
  }
  await runOperation(async () => {
    apiKey.value = '';
    const { profile } = await request({
      type: MessageType.SAVE_PROFILE, displayName, providerId: profileProvider.value,
    });
    profileName.value = '';
    profiles.push(profile);
    renderProfiles(profile.id);
  }, 'added', 'addFailed');
  if (!manageForm.hidden) apiKey.focus();
});

activateButton.addEventListener('click', () => activateProfile(profileSelect.value));

async function activateProfile(id) {
  await runOperation(async () => {
    await request({ type: MessageType.SELECT_PROFILE, id });
    selectedId = id;
    renderProfile();
    renderFallback();
  }, 'updated', 'selectFailed');
}

manageForm.addEventListener('submit', async event => {
  event.preventDefault();
  const id = profileSelect.value;
  const key = apiKey.value.trim();
  apiKey.value = '';
  if (!key) {
    feedback('enterKey');
    return;
  }
  await updateKey({ type: MessageType.SET_API_KEY, id, apiKey: key }, 'keySaved');
});

deleteKeyButton.addEventListener('click', async () => {
  apiKey.value = '';
  await updateKey({ type: MessageType.DELETE_API_KEY, id: profileSelect.value }, 'keyDeleted');
});

fallbackForm.addEventListener('submit', async event => {
  event.preventDefault();
  const enabled = fallbackEnabled.checked;
  const profileId = fallbackProvider.value;
  if (enabled && !profileId) {
    feedback('chooseDifferent');
    return;
  }
  await runOperation(async () => {
    ({ automaticFallback } = await request({
      type: MessageType.SAVE_AUTOMATIC_FALLBACK, enabled, profileId,
    }));
    renderFallback();
  }, 'fallbackSaved', 'fallbackFailed');
});

async function updateKey(message, successMessage) {
  await runOperation(async () => {
    const { profile } = await request(message);
    profiles = profiles.map(entry => entry.id === profile.id ? profile : entry);
    renderProfile();
    renderFallback();
  }, successMessage, 'updateFailed');
}

async function loadProfiles() {
  loaded = false;
  ({ profiles, selectedId, automaticFallback } = await request({ type: MessageType.LIST_PROFILES }));
  renderProfiles();
  loaded = true;
}

firstForm.addEventListener('submit', async event => {
  event.preventDefault();
  if (busy || !loaded || profiles.length) return;
  const apiKey = firstKey.value.trim();
  firstKey.value = '';
  if (!apiKey) {
    feedback('enterKey');
    firstKey.focus();
    return;
  }
  const providerId = firstProvider.value;
  await runOperation(async () => {
    let reply;
    try {
      reply = await chrome.runtime.sendMessage({ type: MessageType.CREATE_FIRST_PROFILE, providerId, apiKey });
    } catch {
      // The worker may have saved before the acknowledgement was lost.
    }
    if (!reply?.ok || !reply.profile) {
      firstForm.hidden = true;
      await loadProfiles();
      feedback(reply?.code === 'profiles-exist'
        ? 'exists'
        : profiles.length ? 'unconfirmed'
          : 'profileFailed');
      status.focus();
      return;
    }
    const { profile } = reply;
    profiles = [profile];
    selectedId = profile.id;
    automaticFallback = { enabled: false, profileId: null };
    renderProfiles();
    feedback('configured', {name: providerNames.get(providerId)});
    status.focus();
  }, '', 'setupFailed');
});

await runOperation(loadProfiles, '', 'loadFailed');
