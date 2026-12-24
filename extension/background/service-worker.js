import { createDraftStore } from './popup-draft.js';
import { installSelection } from './selection.js';
import { sourceDisclosure } from '../response-language.js';
import { admissionIssue, identifyClaim } from '../claim-language.js';
import { checkClaimWithExa, ExaRequestError } from '../providers/initial-provider.js';
import { checkClaimWithLinkup, LinkupRequestError } from '../providers/linkup-provider.js';
import { assessClaimWithExa, assessClaimWithLinkup } from '../providers/claim-assessment.js';
import { collapseRepeatedAssertion } from './claim-draft.js';
import { createHistoryStore } from './check-history.js';
import { validateCheckResult } from './check-result.js';
import { CheckResultKind, createMessageListener, MessageType } from './messages.js';
import { createProfileStore, isEligibleFallbackProfile } from './profile-store.js';

const profileStoreReady = createProfileStore();
const historyStore = createHistoryStore();
const { checkWithHistory } = historyStore;
const removedOriginOffers = new Set();
chrome.storage.onChanged?.addListener((changes, area) => {
  if (area !== 'local') return;
  // Never broadcast storage values or keys. There may be no open History tab.
  if (Object.hasOwn(changes, 'historySavingEnabled')) {
    chrome.runtime.sendMessage({ type: 'history:saving-invalidated' }).catch(() => {});
  }
  if (Object.keys(changes).some(key => key.startsWith('completedCheck:') ||
      key.startsWith('completedCheckEntry:'))) {
    chrome.runtime.sendMessage({ type: 'history:invalidated' }).catch(() => {});
  }
});
const primaryTimeoutMs = 10_000;
const providerChecks = new Map([
  ['exa', checkClaimWithExa],
  ['linkup', checkClaimWithLinkup],
]);
const providerAssessments = new Map([
  ['exa', assessClaimWithExa],
  ['linkup', assessClaimWithLinkup],
]);
const fallbackEligibleCodes = new Set([
  'timeout',
  'usage-limit',
  'rate-limited',
  'linkup-usage-limit',
  'provider-failed',
  'unusable-reply',
]);
profileStoreReady.catch(() => {
  console.error('Could not initialize provider profile storage.');
});

async function isNonEnglish(claim) {
  try {
    const detection = await chrome.i18n.detectLanguage(claim);
    const [primary] = detection.languages;
    if (!primary?.language || primary.language === 'und' || /^en(?:-|$)/i.test(primary.language)) {
      return false;
    }
    return detection.isReliable && primary.percentage >= 80;
  } catch {
    return false;
  }
}

const drafts = createDraftStore(chrome.storage.session);
if (chrome.contextMenus) installSelection(chrome, drafts);
chrome.runtime.onMessage.addListener(createMessageListener({
  drafts,
  extensionId: chrome.runtime.id,
  popupUrl: chrome.runtime.getURL('popup/index.html'),
  settingsUrl: chrome.runtime.getURL('settings/index.html'),
  historyUrl: chrome.runtime.getURL('history/index.html'),
  validateCheckResult,
  handleHistory(message) {
    switch (message.type) {
      case MessageType.HISTORY_LIST: return historyStore.list();
      case MessageType.HISTORY_OPEN: return historyStore.open(message.handle);
      case MessageType.HISTORY_DELETE: return historyStore.deleteEntry(message.handle, message.confirmed);
      case MessageType.HISTORY_CLEAR: return historyStore.clear(message.confirmed);
      case MessageType.HISTORY_STATUS: return historyStore.status();
      case MessageType.HISTORY_SET_SAVING: return historyStore.setSaving(message.enabled);
      case MessageType.HISTORY_RECHECK_CONTEXT: return recheckContext(message.handle);
      case MessageType.HISTORY_RECHECK_SUBMIT: return recheckSubmit(message);
      case MessageType.HISTORY_RECHECK_FALLBACK: return recheckFallback(message);
      default: return { ok: false, code: 'storage-unavailable' };
    }
  },
  getProfileStore: () => profileStoreReady,
  async handleSettings(message) {
    try {
      const store = await profileStoreReady;
      switch (message.type) {
        case MessageType.CREATE_FIRST_PROFILE:
          return await store.createFirstProfile(message.providerId, message.apiKey);
        case MessageType.LIST_PROFILES:
          return { ok: true, ...await store.settingsSnapshot() };
        case MessageType.SAVE_PROFILE: {
          const { id, displayName, providerId } = message;
          if (!providerChecks.has(providerId)) return { ok: false, code: 'unsupported-provider' };
          return { ok: true, profile: await store.saveProfile({ id, displayName, providerId }) };
        }
        case MessageType.SELECT_PROFILE:
          return { ok: true, profile: await store.selectProfile(message.id) };
        case MessageType.SET_API_KEY:
          return { ok: true, profile: await store.setApiKey(message.id, message.apiKey) };
        case MessageType.DELETE_API_KEY:
          return { ok: true, profile: await store.deleteApiKey(message.id) };
        case MessageType.SAVE_AUTOMATIC_FALLBACK:
          return { ok: true, automaticFallback: await store.saveAutomaticFallback(message) };
        default:
          return { ok: false, code: 'unsupported-operation' };
      }
    } catch {
      return { ok: false, code: 'settings-failed' };
    }
  },
  async checkClaim(context, dispatch) {
    const { claim, profile, deadline, assess, language, claimLanguage } = context;
    const store = await profileStoreReady;
    const automaticFallback = await store.getAutomaticFallback();
    if (claimLanguage) {
      const kind = await admissionIssue(claim, context);
      if (kind) return { kind: CheckResultKind.ASSESSMENT, outcome: { kind } };
    } else if (await isNonEnglish(claim)) { // Legacy English-only messages.
      return validateCheckResult({ kind: CheckResultKind.UNSUPPORTED, reason: 'non-english' });
    }
    let apiKey;
    if (assess) {
      if (!profile) return { kind: CheckResultKind.FAILURE, code: 'missing-profile' };
      const assessProvider = providerAssessments.get(profile.providerId);
      if (!assessProvider) return { kind: CheckResultKind.FAILURE, code: 'unsupported-provider' };
      apiKey = await store.getApiKey(profile.id);
      if (!apiKey) return { kind: CheckResultKind.FAILURE, code: 'missing-key' };
      let outcome = await runProviderAssessment(assessProvider, { claim, claimLanguage, apiKey, deadline, dispatch });
      if (isExaLimit(profile, outcome)) {
        outcome = await retryWithLinkup(store, deadline, alternative =>
          runProviderAssessment(assessClaimWithLinkup, { claim, claimLanguage, apiKey: alternative.apiKey, deadline }));
      }
      if (outcome.kind === CheckResultKind.FAILURE) return outcome;
      if (outcome.kind !== 'checkable') return { kind: CheckResultKind.ASSESSMENT, outcome };
    }
    return checkWithHistory(claim, deadline, () =>
      runEvidenceCheck({ context, claim, profile, store, apiKey, deadline, automaticFallback, language }));
  },
  async checkFallback(context, dispatch) {
    const { claim, profileId, primaryProviderId, language } = context;
    const store = await profileStoreReady;
    // Join the same history queue, but start the manual fallback budget at provider dispatch.
    return checkWithHistory(claim, Infinity, async () => {
      let profile;
      try {
        profile = await store.getProfile(profileId);
      } catch {
        return { kind: CheckResultKind.FAILURE, code: 'fallback-unavailable' };
      }
      if (!isEligibleFallbackProfile(profile, primaryProviderId)) {
        return { kind: CheckResultKind.FAILURE, code: 'fallback-unavailable' };
      }
      const fallbackDeadline = performance.now() + 30_000;
      const result = await runProviderCheck({ context, claim, language, profile, store, timeoutMs: 30_000, dispatch });
      return performance.now() >= fallbackDeadline ? { kind: CheckResultKind.FAILURE, code: 'timeout' } : result;
    });
  },
}));

function displayName(profile) {
  if (profile?.displayName) return profile.displayName;
  if (profile?.providerId === 'exa') return 'Exa';
  if (profile?.providerId === 'linkup') return 'Linkup';
  return 'Selected provider';
}

async function recheckContext(handle) {
  const opened = await historyStore.open(handle);
  if (!opened.ok) return opened;
  try {
    const store = await profileStoreReady;
    const profile = await store.getSelectedProfile();
    const profiles = await store.listProfiles();
    const automatic = await store.getAutomaticFallback();
    const alternative = profiles.find(candidate => isEligibleFallbackProfile(candidate, profile?.providerId));
    const automaticProfile = automatic.enabled === true
      ? profiles.find(candidate => candidate.id === automatic.profileId &&
        isEligibleFallbackProfile(candidate, profile?.providerId)) : undefined;
    const status = await historyStore.status();
    return {
      ok: true,
      origin: {
        handle: opened.entry.handle,
        claim: opened.entry.claim,
        claimLanguage: opened.entry.result.claimLanguage,
        sourceLanguage: opened.entry.result.sourceLanguage,
        responseLanguage: opened.entry.result.responseLanguage,
        completedAt: opened.entry.completedAt,
        occurrenceIndex: opened.entry.occurrenceIndex,
        occurrenceCount: opened.entry.occurrenceCount,
      },
      provider: {
        providerId: profile?.providerId ?? 'unavailable',
        displayName: displayName(profile),
        state: !profile ? 'missing-profile' : !providerChecks.has(profile.providerId)
          ? 'unavailable' : profile.hasApiKey ? 'ready' : 'missing-key',
      },
      fallback: automaticProfile
        ? { mode: 'automatic', displayName: displayName(automaticProfile) }
        : alternative ? { mode: 'manual', displayName: displayName(alternative) }
          : { mode: 'unavailable' },
      savingStatus: status.ok ? status.status : 'unknown',
    };
  } catch {
    return {
      ok: true,
      origin: {
        handle: opened.entry.handle,
        claim: opened.entry.claim,
        claimLanguage: opened.entry.result.claimLanguage,
        sourceLanguage: opened.entry.result.sourceLanguage,
        responseLanguage: opened.entry.result.responseLanguage,
        completedAt: opened.entry.completedAt,
        occurrenceIndex: opened.entry.occurrenceIndex,
        occurrenceCount: opened.entry.occurrenceCount,
      },
      provider: { providerId: 'unavailable', displayName: 'Selected provider', state: 'unavailable' },
      fallback: { mode: 'unavailable' },
      savingStatus: 'unknown',
    };
  }
}

async function finishFresh(operationId, submittedClaim, outcome) {
  if (!outcome?.evidence) return { ...outcome, operationId, submittedClaim };
  let timer;
  try {
    const feedback = await Promise.race([
      outcome.acknowledgement,
      new Promise(resolve => { timer = setTimeout(resolve, 1_000, { saveStatus: 'unverified' }); }),
    ]);
    return {
      ...outcome.evidence,
      operationId,
      submittedClaim,
      completedAt: outcome.completedAt,
      ...feedback,
    };
  } finally {
    clearTimeout(timer);
  }
}

function choiceKey(message) {
  return JSON.stringify([message.claimLanguage, message.confirmed, message.sourceChoice, message.language]);
}

async function recheckSubmit(message) {
  const submittedClaim = collapseRepeatedAssertion(message.claim.trim());
  const removalKey = JSON.stringify([message.handle, submittedClaim, choiceKey(message)]);
  if (!message.continueAfterRemoval) {
    const origin = await historyStore.open(message.handle);
    if (!origin.ok) {
      removedOriginOffers.add(removalKey);
      return {
        kind: CheckResultKind.FAILURE,
        code: 'origin-removed',
        operationId: message.operationId,
        submittedClaim,
      };
    }
    removedOriginOffers.delete(removalKey);
  } else if (!removedOriginOffers.delete(removalKey)) {
    return {
      kind: CheckResultKind.FAILURE,
      code: 'origin-removed',
      operationId: message.operationId,
      submittedClaim,
    };
  }
  const deadline = performance.now() + 30_000;
  try {
    const store = await profileStoreReady;
    const profile = await store.getSelectedProfile();
    const automaticFallback = await store.getAutomaticFallback();
    const issue = message.claimLanguage ? await admissionIssue(submittedClaim, message)
      : await isNonEnglish(submittedClaim) ? 'unsupported' : null;
    if (issue) return {
      // Never send a disputed identification for evidence.
      kind: CheckResultKind.ASSESSMENT,
      operationId: message.operationId,
      submittedClaim,
      outcome: { kind: issue },
    };
    if (!profile) return finishFresh(message.operationId, submittedClaim,
      { kind: CheckResultKind.FAILURE, code: 'missing-profile' });
    const assessProvider = providerAssessments.get(profile.providerId);
    if (!assessProvider) return finishFresh(message.operationId, submittedClaim,
      { kind: CheckResultKind.FAILURE, code: 'unsupported-provider' });
    const apiKey = await store.getApiKey(profile.id);
    if (!apiKey) return finishFresh(message.operationId, submittedClaim,
      { kind: CheckResultKind.FAILURE, code: 'missing-key' });
    let assessment = await runProviderAssessment(assessProvider, {
      claim: submittedClaim, claimLanguage: message.claimLanguage, apiKey, deadline,
    });
    if (isExaLimit(profile, assessment)) {
      assessment = await retryWithLinkup(store, deadline, alternative =>
        runProviderAssessment(assessClaimWithLinkup, {
          claim: submittedClaim, claimLanguage: message.claimLanguage, apiKey: alternative.apiKey, deadline,
        }));
    }
    if (assessment.kind === CheckResultKind.FAILURE) {
      return finishFresh(message.operationId, submittedClaim, assessment);
    }
    if (assessment.kind !== 'checkable') {
      return {
        kind: CheckResultKind.ASSESSMENT,
        operationId: message.operationId,
        submittedClaim,
        outcome: assessment.kind === 'rewrite'
          ? { kind: 'rewrite', text: assessment.text }
          : { kind: assessment.kind },
      };
    }
    const outcome = await historyStore.checkFresh(message.operationId, submittedClaim, deadline, () =>
      runEvidenceCheck({ context: message, claim: submittedClaim, language: message.language, profile, store, apiKey, deadline, automaticFallback }), choiceKey(message));
    return finishFresh(message.operationId, submittedClaim, outcome);
  } catch {
    return { kind: CheckResultKind.FAILURE, code: 'check-failed',
      operationId: message.operationId, submittedClaim };
  }
}

async function recheckFallback(message) {
  const submittedClaim = message.claim.trim();
  try {
    const store = await profileStoreReady;
    const outcome = await historyStore.checkFresh(message.operationId, submittedClaim, Infinity, async () => {
      let profile;
      try {
        profile = await store.getProfile(message.profileId);
      } catch {
        return { kind: CheckResultKind.FAILURE, code: 'fallback-unavailable' };
      }
      if (!isEligibleFallbackProfile(profile, message.primaryProviderId)) {
        return { kind: CheckResultKind.FAILURE, code: 'fallback-unavailable' };
      }
      const deadline = performance.now() + 30_000;
      const result = await runProviderCheck({
        context: message, claim: submittedClaim, language: message.language, profile, store, timeoutMs: 30_000,
      });
      return performance.now() >= deadline
        ? { kind: CheckResultKind.FAILURE, code: 'timeout' } : result;
    }, choiceKey(message));
    return finishFresh(message.operationId, submittedClaim, outcome);
  } catch {
    return { kind: CheckResultKind.FAILURE, code: 'check-failed',
      operationId: message.operationId, submittedClaim };
  }
}

function isExaLimit(profile, result) {
  return profile?.providerId === 'exa' && result.kind === CheckResultKind.FAILURE &&
    (result.code === 'rate-limited' || result.code === 'usage-limit');
}

async function retryWithLinkup(store, deadline, run) {
  const timeout = { kind: CheckResultKind.FAILURE, code: 'timeout' };
  const failed = { kind: CheckResultKind.FAILURE, code: 'automatic-fallback-failed' };
  if (performance.now() >= deadline) return timeout;
  const alternative = await store.getConfiguredProviderProfile('linkup');
  if (performance.now() >= deadline) return timeout;
  if (!alternative) return failed;

  const result = await run(alternative);
  return result.kind === CheckResultKind.FAILURE && !['timeout', 'language-unavailable'].includes(result.code) ? failed : result;
}

// Catch obvious losses only. The user reviews the meaning before resubmission.
function preservesDetails(original, suggestion) {
  const details = text => text.toLowerCase().match(
    /\d+(?:[.,]\d+)*|(?<!\p{L})(?:not|never|no|may|possibly|might|не|нет|возможно|אין|לא|ייתכן)(?!\p{L})/gu) ?? [];
  return details(original).join('|') === details(suggestion).join('|');
}

async function runProviderAssessment(assessProvider, { claim, claimLanguage, apiKey, deadline, dispatch }) {
  const timeoutMs = Math.floor(deadline - performance.now());
  if (timeoutMs <= 0) return { kind: CheckResultKind.FAILURE, code: 'timeout' };
  try {
    dispatch?.();
    const outcome = await assessProvider({ claim, claimLanguage, apiKey, timeoutMs });
    if (claimLanguage && outcome.kind === 'rewrite') {
      const language = await identifyClaim(outcome.text);
      if ((language !== claimLanguage && language !== 'uncertain') || outcome.text === claim ||
          !preservesDetails(claim, outcome.text)) return { kind: 'unclear' };
    }
    return outcome;
  } catch (error) {
    if (!(error instanceof ExaRequestError) && !(error instanceof LinkupRequestError)) throw error;
    return { kind: CheckResultKind.FAILURE, code: error.code };
  }
}

async function runEvidenceCheck({ context, claim, language, profile, store, apiKey, deadline, automaticFallback }) {
  const result = await runProviderCheck({ context, claim, language, profile, store, apiKey, deadline, timeoutMs: primaryTimeoutMs });
  if (isExaLimit(profile, result)) {
    return retryWithLinkup(store, deadline, alternative =>
      runProviderCheck({ context, claim, language, profile: alternative, apiKey: alternative.apiKey, deadline }));
  }
  if (result.kind !== CheckResultKind.FAILURE || !fallbackEligibleCodes.has(result.code)) return result;
  if (performance.now() >= deadline) return result;
  if (automaticFallback.enabled === true) {
    const alternative = await store.getAutomaticFallbackProfile(
      automaticFallback.profileId, profile.providerId,
    );
    if (performance.now() >= deadline) return result;
    if (alternative) {
      const retry = await runProviderCheck({
        context, claim, language, profile: alternative, apiKey: alternative.apiKey, deadline,
      });
      return retry.kind === CheckResultKind.FAILURE && retry.code !== 'language-unavailable'
        ? { kind: CheckResultKind.FAILURE, code: 'automatic-fallback-failed' }
        : retry;
    }
    if ((await store.getAutomaticFallback()).enabled || performance.now() >= deadline) {
      return result;
    }
  }
  const profiles = await store.listProfiles();
  const alternative = profiles.find(candidate => isEligibleFallbackProfile(candidate, profile.providerId));
  if (alternative) {
    return {
      ...result,
      fallbackProfileId: alternative.id,
      primaryProviderId: profile.providerId,
    };
  }
  return result;
}

async function runProviderCheck({ context, claim, language, profile, store, apiKey, dispatch, timeoutMs = Infinity, deadline = Infinity }) {
  if (!profile) {
    return { kind: CheckResultKind.FAILURE, code: 'missing-profile' };
  }
  const checkProvider = providerChecks.get(profile.providerId);
  if (!checkProvider) {
    return { kind: CheckResultKind.FAILURE, code: 'unsupported-provider' };
  }
  apiKey ??= await store.getApiKey(profile.id);
  if (!apiKey) {
    return { kind: CheckResultKind.FAILURE, code: 'missing-key' };
  }

  const allowance = Math.min(timeoutMs, Math.floor(deadline - performance.now()));
  if (allowance <= 0) return { kind: CheckResultKind.FAILURE, code: 'timeout' };

  let providerResult;
  try {
    dispatch?.();
    providerResult = await checkProvider({ claim, language, sourceLanguage: context.sourceLanguage, apiKey, timeoutMs: allowance });
  } catch (error) {
    if (!(error instanceof ExaRequestError) && !(error instanceof LinkupRequestError)) throw error;
    return { kind: CheckResultKind.FAILURE, code: error.code };
  }

  try {
    if (context.claimLanguage && providerResult.kind === CheckResultKind.EVIDENCE) {
      providerResult.claimLanguage = context.claimLanguage;
      providerResult.sourceLanguage = context.sourceLanguage;
      providerResult.sourceDisclosure = sourceDisclosure(context.sourceLanguage,
        providerResult.citations.map(citation => citation.language));
    }
    return validateCheckResult(providerResult);
  } catch {
    return { kind: CheckResultKind.FAILURE, code: 'unusable-reply' };
  }
}
