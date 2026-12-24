import { readLanguage, useLanguage, t, label } from '../localization.js';
import { mountSessionDraft } from './session-draft.js';
import { mountClaimControls, setPassage, unsupportedLanguage, uncertainLanguage } from '../claim-language.js';
import { checkRecovery } from '../check-recovery.js';
import { languageFields, languageNotice, sourceNotice, showExplanation } from '../response-language.js';
import { collapseRepeatedAssertion } from '../background/claim-draft.js';
import { validateCheckResult } from '../background/check-result.js';
import { CheckResultKind, MessageType, Verdict } from '../background/messages.js';

const labels = {
  [Verdict.SUPPORTED]: 'supported',
  [Verdict.CONTRADICTED]: 'contradicted',
  [Verdict.INCONCLUSIVE]: 'inconclusive',
};

const emptyClaimMessage = 'emptyClaim';
const assessmentGuidance = new Map([
  ['unsupported-language', unsupportedLanguage],
  ['language-uncertain', uncertainLanguage],
  ['unclear', 'unclear'],
  ['unsupported', 'opinion'],
  ['multiple-claims', 'multiple'],
]);
const genericFailure = 'generic';

function saveFeedback({ saveStatus, saveReason }) {
  switch (saveStatus) {
    case 'saved': return t('saved');
    case 'reused': return t('reused');
    case 'paused': return t('paused');
    case 'unsaved':
      if (saveReason === 'capacity') return t('capacity');
      if (saveReason === 'occupied') return t('occupied');
      if (saveReason === 'unknown-preference') return t('unknownSave');
      return t('unavailableSave');
    default: return t('verifySave');
  }
}

const setupMessages = new Map([
  ['empty', 'connectPrompt'],
  ['select', 'selectPrompt'],
  ['key-and-select', 'savePrompt'],
  ['missing-key', 'missingPrompt'],
  ['unsupported', 'unsupportedPrompt'],
  ['unknown', 'unknownPrompt'],
  ['configured', ''],
]);

export function mountPopup(page, sendMessage, getContext, receiveSelection, initializing = false) {
  const language = page.getElementById('response-language');
  const form = page.getElementById('claim-form');
  const claim = page.getElementById('claim');
  const submit = page.getElementById('submit-check');
  const status = page.getElementById('status');
  const disclosure = page.getElementById('saving-disclosure');
  const feedback = page.getElementById('save-feedback');
  const recoverySettings = page.getElementById('recovery-settings');
  const fallback = page.getElementById('fallback-check');
  const result = page.getElementById('result');
  const verdict = page.getElementById('verdict');
  const checkedClaim = page.getElementById('checked-claim');
  const explanation = page.getElementById('explanation');
  const sources = page.getElementById('sources');
  const citations = page.getElementById('citations');
  const controls = mountClaimControls(id => page.getElementById(id), claim, status, invalidateFallback, changed);
  let busy = false;
  let readingPreference = false;
  let preferenceRevision = 0;
  let fallbackAttempt;
  let draftRevision = 0;

  const panel = page.getElementById('setup-panel');
  const setupMessage = page.getElementById('setup-message');
  const retry = page.getElementById('retry-setup');
  const warning = page.getElementById('draft-warning');
  const headerSettings = page.getElementById('header-settings');
  const setupSettings = page.getElementById('setup-settings');
  let completedRevision;
  let setupRevision = 0;
  let setupBlocked = initializing;
  let deciding = false;

  const session = getContext && mountSessionDraft({
    page, claim, controls, language, sendMessage, getContext, updateWarning, receiveSelection,
    onLock(value) {
      deciding = value;
      claim.readOnly = value;
      controls.pending(value);
      language.disabled = value;
      fallback.disabled = value;
      updateAvailability();
    },
    onImport() {
      draftRevision++;
      invalidateFallback();
      status.textContent = '';
      recoverySettings.hidden = true;
    },
    onDiscard(focus = true) {
      draftRevision++;
      claim.value = '';
      controls.reset();
      language.value = 'en';
      invalidateFallback();
      recoverySettings.hidden = true;
      status.textContent = '';
      if (focus) claim.focus();
    },
  });

  function changed(kind) {
    invalidateFallback();
    if (!session) return;
    if (kind === 'choice' && (!claim.value.trim() || completedRevision === draftRevision)) {
      session.cancelRead();
      return;
    }
    draftRevision++;
    session.edit();
  }

  function updateWarning() {
    const target = !panel.hidden ? setupSettings : !recoverySettings.hidden ? recoverySettings : null;
    const needsWarning = !session?.reliable && claim.value.trim() && completedRevision !== draftRevision;
    warning.hidden = !needsWarning || !target || session?.copyAdvice === true;
    if (!warning.hidden && target.nextElementSibling !== warning) target.after(warning);
    for (const link of [headerSettings, setupSettings, recoverySettings]) {
      if (needsWarning && (target || session?.copyAdvice) && (link === headerSettings || link === target)) {
        link.setAttribute('aria-describedby', session?.copyAdvice ? 'draft-status' : 'draft-warning');
      } else link.removeAttribute('aria-describedby');
    }
  }

  function blocked() {
    return deciding || busy || readingPreference || setupBlocked;
  }

  function updateAvailability() {
    submit.setAttribute('aria-disabled', String(blocked()));
    fallback.setAttribute('aria-disabled', String(busy || readingPreference));
  }

  async function refreshSetup() {
    const revision = ++setupRevision;
    setupBlocked = true;
    updateAvailability();
    let timer;
    let state = 'unknown';
    try {
      const reply = await Promise.race([
        sendMessage({ type: MessageType.SETUP_STATUS }),
        new Promise(resolve => { timer = setTimeout(resolve, 1000); }),
      ]);
      if (setupMessages.has(reply?.state)) state = reply.state;
    } catch {
      // An unreadable profile list is not evidence of missing setup.
    } finally {
      clearTimeout(timer);
    }
    if (revision !== setupRevision) return;
    panel.hidden = state === 'configured';
    if (!panel.hidden) recoverySettings.hidden = true;
    updateWarning();
    if (panel.hidden) setupMessage.textContent = '';
    else label(setupMessage, setupMessages.get(state));
    retry.hidden = state !== 'unknown';
    setupBlocked = state !== 'configured' && state !== 'unknown';
    submit.setAttribute('aria-describedby', 'provider-disclosure saving-disclosure' +
      (panel.hidden ? '' : ' setup-message'));
    updateAvailability();
  }
  updateAvailability();
  retry.addEventListener('click', refreshSetup);

  function setBusy(value) {
    busy = value;
    controls?.pending(value);
    if (language) language.disabled = value;
    // Keep the button in the focus order. The form handler blocks repeat activation.
    updateAvailability();
    label(submit, value ? 'checking' : 'check');
    fallback.disabled = value;
  }

  async function refreshSaving() {
    const revision = ++preferenceRevision;
    readingPreference = true;
    updateAvailability();
    let timer;
    let state = 'unknown';
    try {
      const reply = await Promise.race([
        sendMessage({ type: MessageType.HISTORY_STATUS }),
        new Promise(resolve => { timer = setTimeout(resolve, 1000); }),
      ]);
      if (reply?.ok) state = reply.status;
    } catch {
      // A missing preference response does not establish whether saving is on.
    } finally {
      clearTimeout(timer);
    }
    if (revision !== preferenceRevision) return;
    label(disclosure, state === 'enabled' ? 'savingOn' : state === 'paused' ? 'savingPaused' : 'savingUnknown');
    disclosure.toggleAttribute('data-warning', state !== 'enabled');
    readingPreference = false;
    updateAvailability();
  }

  function showFailure(response, claimText, allowFallback, choices) {
    fallbackAttempt = undefined;
    fallback.hidden = true;
    const [message, action] = checkRecovery(response?.code, t(genericFailure), language?.value);
    status.textContent = message;
    recoverySettings.hidden = action !== 'settings';
    updateWarning();
    if (allowFallback && response?.fallbackProfileId && response?.primaryProviderId) {
      fallbackAttempt = {
        choices,
        claim: claimText,
        profileId: response.fallbackProfileId,
        primaryProviderId: response.primaryProviderId,
      };
      fallback.hidden = false;
    }
  }

  form.addEventListener('submit', event => {
    event.preventDefault();
    if (!blocked()) return submitClaim(collapseRepeatedAssertion(claim.value.trim()));
  });
  language?.addEventListener('change', () => changed('choice'));
  claim.addEventListener('input', () => {
    draftRevision++;
    if (busy) status.textContent = '';
    updateWarning();
    controls?.update();
    invalidateFallback();
    session?.edit();
  });
  function invalidateFallback() {
    if (!fallbackAttempt) return;
    fallbackAttempt = undefined;
    fallback.hidden = true;
    status.textContent = '';
  }
  fallback.addEventListener('click', () => {
    if (deciding || busy || readingPreference || !fallbackAttempt) return;
    const attempt = fallbackAttempt;
    if (page.activeElement === fallback) submit.focus();
    return submitClaim(attempt.claim, attempt);
  });

  async function submitClaim(claimText, alternative) {
    const submittedRevision = draftRevision;
    fallbackAttempt = undefined;
    fallback.hidden = true;
    recoverySettings.hidden = true;
    updateWarning();
    result.hidden = true;
    feedback.textContent = '';
    feedback.toggleAttribute('data-warning', false);
    verdict.textContent = '';
    checkedClaim.textContent = '';
    explanation.textContent = '';
    citations.replaceChildren();
    session?.cancelRead();
    if (!claimText) {
      label(status, emptyClaimMessage);
      return;
    }
    let attempt;
    let sent = false;
    setBusy(true);
    label(status, alternative ? 'trying' : 'checkingClaim');

    try {
      const choices = alternative ? alternative.choices : controls ? await controls.resolve() : {};
      if (submittedRevision !== draftRevision) {
        label(status, 'draftChanged');
        return;
      }
      if (!choices) return;
      attempt = session?.submit();
      sent = true;
      const metadata = attempt ? { draft: attempt } : {};
      const response = await sendMessage(alternative ? {
        ...metadata,
        type: MessageType.CHECK_FALLBACK,
        ...choices,
        ...languageFields(language),
        claim: claimText,
        profileId: alternative.profileId,
        primaryProviderId: alternative.primaryProviderId,
      } : { ...metadata, type: MessageType.SUBMIT_CLAIM, claim: claimText, ...choices, ...languageFields(language) });
      if (session && submittedRevision !== draftRevision) return;
      if (response?.kind === CheckResultKind.ASSESSMENT) {
        if (submittedRevision !== draftRevision) {
          label(status, 'draftChanged');
          return;
        }
        const outcome = response.outcome;
        if (outcome?.kind === 'rewrite' && typeof outcome.text === 'string' && outcome.text.trim()) {
          if (controls) controls.suggest(outcome.text);
          else claim.value = outcome.text;
          claim.focus?.();
          draftRevision++;
          session?.recover(attempt);
          label(status, 'review');
          return;
        }
        if (outcome?.kind === 'language-uncertain') controls?.clarify();
        const guidance = assessmentGuidance.get(outcome?.kind);
        if (guidance) {
          label(status, guidance);
          return;
        }
        throw new Error('Unusable assessment');
      }
      if (response?.kind === CheckResultKind.UNSUPPORTED && response.reason === 'empty-claim') {
        label(status, emptyClaimMessage);
        return;
      }
      if (response?.kind === CheckResultKind.FAILURE) {
        showFailure(response, claimText, !alternative && submittedRevision === draftRevision, choices);
        if (['missing-profile', 'missing-key', 'unsupported-provider'].includes(response.code)) {
          await refreshSetup();
        }
        return;
      }

      const checkedResult = validateCheckResult(response);
      if (checkedResult.kind === CheckResultKind.UNSUPPORTED) {
        label(status, ({ opinion: 'legacyOpinion', 'multiple-claims': 'legacyMultiple' })[checkedResult.reason] ?? 'legacyEnglish');
        return;
      }

      label(verdict, labels[checkedResult.verdict]);
      if (controls) {
        const passage = page.createElement('bdi');
        setPassage(passage, checkedResult.claimLanguage ?? choices.claimLanguage);
        passage.textContent = claimText;
        checkedClaim.textContent = t('checked');
        checkedClaim.append(passage);
      } else {
        checkedClaim.textContent = t('checked') + claimText;
      }
      showExplanation(explanation, checkedResult);
      for (const { title, url } of checkedResult.citations) {
        const item = page.createElement('li');
        const link = page.createElement('a');
        link.dir = 'auto';
        link.href = url;
        link.textContent = title;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        item.append(link);
        citations.append(item);
      }
      sources.hidden = checkedResult.citations.length === 0;
      completedRevision = submittedRevision;
      session?.complete(attempt, response);
      result.hidden = false;
      label(status, labels[checkedResult.verdict]);
      feedback.textContent = saveFeedback(response);
      if (language) {
        const requested = language.value;
        const reused = response.saveStatus === 'reused';
        const preferred = choices.sourceChoice === 'match' ? choices.claimLanguage : choices.sourceChoice;
        feedback.textContent += ' ' + languageNotice(checkedResult, requested, reused);
        if (controls) {
          const notice = sourceNotice(checkedResult, preferred, reused, requested);
          feedback.textContent += ' ' + notice;
        }
        if (submittedRevision === draftRevision) {
          language.value = 'en';
          controls?.reset();
        }
      }
      feedback.toggleAttribute('data-warning', !['saved', 'reused'].includes(response.saveStatus));
    } catch {
      if (submittedRevision === draftRevision) showFailure(undefined, claimText, false);
    } finally {
      if (sent && submittedRevision === draftRevision && completedRevision !== submittedRevision) {
        session?.recover(attempt);
      }
      updateWarning();
      setBusy(false);
    }
  }
  function localized() {
    controls?.render();
    session?.render();
  }
  return { localized, refreshSaving, refreshSetup, ready: session?.ready };
}

async function receiveSelection(windowId, isPrivate) {
  if (!chrome.runtime.getContexts || !chrome.extension.getViews({ type: 'popup' }).includes(window)) return;
  const views = await chrome.runtime.getContexts({ contextTypes: ['POPUP'] });
  const candidates = views.filter(view => view.windowId < 0 || view.windowId === windowId);
  if (candidates.length !== 1 || !candidates[0].documentId) return;
  return new Promise(resolve => {
    const port = chrome.runtime.connect({ name: 'selection' });
    const timer = setTimeout(() => close(), 3000);
    function close(value) {
      clearTimeout(timer);
      resolve(value);
      port.disconnect();
    }
    port.onMessage.addListener(close);
    port.onDisconnect.addListener(() => close());
    port.postMessage({ windowId, private: isPrivate, documentId: candidates[0].documentId });
  });
}

if (typeof document !== 'undefined') {
  const main = document.querySelector('main');
  main.setAttribute('aria-busy', 'true');
  const containingWindow = chrome.windows.getCurrent({ populate: false });
  const localization = readLanguage().then(code => useLanguage(code, document));
  const { localized, refreshSaving, refreshSetup } = mountPopup(document, message => chrome.runtime.sendMessage(message),
    async () => (await containingWindow).incognito,
    async context => receiveSelection((await containingWindow).id, context), true);
  await localization;
  localized();
  main.removeAttribute('aria-busy');
  chrome.runtime.onMessage.addListener((message, sender) => {
    if (sender.id === chrome.runtime.id && !sender.tab && message?.type === 'history:saving-invalidated') {
      refreshSaving();
    }
  });
  refreshSetup();
  refreshSaving();
}
