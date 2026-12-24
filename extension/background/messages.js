import { validAttempt, validDraftRequest } from './popup-draft.js';
import { isLanguage } from '../response-language.js';
import { collapseRepeatedAssertion } from './claim-draft.js';

export const MessageType = Object.freeze({
  CHECK_CLAIM: 'check:claim',
  SUBMIT_CLAIM: 'claim:submit',
  CHECK_FALLBACK: 'check:fallback',
  HISTORY_STATUS: 'history:status',
  HISTORY_LIST: 'history:list',
  HISTORY_OPEN: 'history:open',
  HISTORY_DELETE: 'history:delete',
  HISTORY_CLEAR: 'history:clear',
  HISTORY_SET_SAVING: 'history:set-saving',
  HISTORY_RECHECK_CONTEXT: 'history:recheck-context',
  HISTORY_RECHECK_SUBMIT: 'history:recheck-submit',
  HISTORY_RECHECK_FALLBACK: 'history:recheck-fallback',
  SETUP_STATUS: 'setup:status',
  CREATE_FIRST_PROFILE: 'settings:create-first-profile',
  LIST_PROFILES: 'settings:list-profiles',
  SAVE_PROFILE: 'settings:save-profile',
  SELECT_PROFILE: 'settings:select-profile',
  SET_API_KEY: 'settings:set-api-key',
  DELETE_API_KEY: 'settings:delete-api-key',
  SAVE_AUTOMATIC_FALLBACK: 'settings:save-automatic-fallback',
});

export const CheckResultKind = Object.freeze({
  ASSESSMENT: 'assessment',
  EVIDENCE: 'evidence',
  UNSUPPORTED: 'unsupported',
  FAILURE: 'failure',
});

export const Verdict = Object.freeze({
  SUPPORTED: 'supported',
  CONTRADICTED: 'contradicted',
  INCONCLUSIVE: 'inconclusive',
});

const settingsTypes = new Set([
  MessageType.LIST_PROFILES,
  MessageType.CREATE_FIRST_PROFILE,
  MessageType.SAVE_PROFILE,
  MessageType.SELECT_PROFILE,
  MessageType.SET_API_KEY,
  MessageType.DELETE_API_KEY,
  MessageType.SAVE_AUTOMATIC_FALLBACK,
]);

const claimTimeoutMs = 30_000;
const saveWaitMs = 1_000;

// The lifecycle belongs to one caller, even when History shares the evidence.
function lifecycle(drafts, attempt) {
  if (!attempt) return;
  let dispatched = false;
  const clear = revision => drafts({ type: 'draft:clear', ...attempt, revision });
  return {
    removalRevision: crypto.randomUUID(),
    dispatch() {
      if (dispatched) return;
      dispatched = true;
      void clear(attempt.token);
    },
    async complete() {
      let timer;
      try {
        return await Promise.race([clear(this.removalRevision),
          new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
      } finally {
        clearTimeout(timer);
      }
    },
  };
}

async function finishCheck(outcome, draft) {
  if (!outcome?.evidence) return outcome;
  const cleanup = draft?.complete();
  let timer;
  try {
    const feedback = await Promise.race([
      outcome.acknowledgement,
      new Promise(resolve => { timer = setTimeout(resolve, saveWaitMs, { saveStatus: 'unverified' }); }),
    ]);
    const removal = await cleanup;
    return { ...outcome.evidence, ...feedback,
      ...(draft && { draftStatus: removal?.status ?? 'unavailable' }),
      ...(draft && !['confirmed', 'superseded'].includes(removal?.status) &&
        { draftRemovalRevision: draft.removalRevision }),
      ...(outcome.evidence.claimLanguage && { completedAt: outcome.completedAt }) };
  } finally {
    clearTimeout(timer);
  }
}

const historyFields = new Map([
  [MessageType.HISTORY_STATUS, []],
  [MessageType.HISTORY_LIST, []],
  [MessageType.HISTORY_OPEN, ['handle']],
  [MessageType.HISTORY_DELETE, ['handle', 'confirmed']],
  [MessageType.HISTORY_CLEAR, ['confirmed']],
  [MessageType.HISTORY_SET_SAVING, ['enabled']],
  [MessageType.HISTORY_RECHECK_CONTEXT, ['handle']],
  [MessageType.HISTORY_RECHECK_SUBMIT, ['handle', 'claim', 'operationId', 'continueAfterRemoval']],
  [MessageType.HISTORY_RECHECK_FALLBACK, ['operationId', 'claim', 'profileId', 'primaryProviderId']],
]);

// Handles are opaque UUIDs. Only the worker can resolve one to a storage key.
function isHandle(value) {
  return typeof value === 'string' &&
    /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i.test(value);
}

const choiceFields = ['claimLanguage', 'sourceChoice', 'confirmed'];

function validChoices(message) {
  if (!choiceFields.some(key => Object.hasOwn(message, key))) return true;
  return choiceFields.every(key => Object.hasOwn(message, key)) &&
    isLanguage(message.claimLanguage) && isLanguage(message.language) &&
    (message.sourceChoice === 'match' || isLanguage(message.sourceChoice)) &&
    typeof message.confirmed === 'boolean';
}

function checkChoices({ language, claimLanguage, sourceChoice, confirmed }) {
  if (!claimLanguage) return language ? { language } : {};
  return { language, claimLanguage, confirmed, sourceChoice,
    sourceLanguage: sourceChoice === 'match' ? claimLanguage : sourceChoice };
}

function validHistoryRequest(message, fields) {
  const submission = fields.includes('operationId');
  if (submission && Object.hasOwn(message, 'language')) {
    fields = [...fields, 'language', ...(message.claimLanguage ? choiceFields : [])];
  }
  return !Array.isArray(message) && Object.hasOwn(message, 'type') &&
    Object.keys(message).length === fields.length + 1 &&
    fields.every(field => Object.hasOwn(message, field) && (
      submission && choiceFields.includes(field) ? validChoices(message) :
      field === 'language' ? isLanguage(message.language) :
      field === 'handle' ? isHandle(message.handle) :
      field === 'confirmed' ? message.confirmed === true :
      field === 'operationId' ? isHandle(message.operationId) :
      field === 'continueAfterRemoval' ? typeof message.continueAfterRemoval === 'boolean' :
      ['claim', 'profileId', 'primaryProviderId'].includes(field)
        ? typeof message[field] === 'string' && Boolean(message[field].trim()) :
        typeof message.enabled === 'boolean'
    ));
}

function occurrence({ occurrenceIndex: index, occurrenceCount: count }) {
  if (index === undefined && count === undefined) return {};
  if (!Number.isSafeInteger(index) || !Number.isSafeInteger(count) ||
      count < 2 || index < 1 || index > count) throw new Error('Invalid occurrence');
  return { occurrenceIndex: index, occurrenceCount: count };
}

function summary(item) {
  const { handle, unavailable, claim, completedAt, verdict } = item;
  if (!isHandle(handle)) throw new Error('Invalid selection');
  if (Number.isSafeInteger(unavailable) && unavailable > 0) return { handle, unavailable };
  if (unavailable !== undefined || typeof claim !== 'string' || !claim || claim !== claim.trim() ||
      !Number.isFinite(completedAt) || !Number.isFinite(new Date(completedAt).getTime()) ||
      !Object.values(Verdict).includes(verdict)) throw new Error('Invalid summary');
  return { handle, claim, completedAt, verdict, ...occurrence(item),
    ...(isLanguage(item.claimLanguage) && { claimLanguage: item.claimLanguage }),
    ...(isLanguage(item.responseLanguage) && { responseLanguage: item.responseLanguage }) };
}

const historyErrors = new Set([
  'stale-selection', 'unsupported-browser', 'storage-unavailable', 'unknown-preference',
  'capacity', 'uncertain-mutation',
]);
const providerStates = new Set(['ready', 'missing-profile', 'missing-key', 'unavailable']);
const fallbackModes = new Set(['manual', 'automatic', 'unavailable']);
const savingStates = new Set(['enabled', 'paused', 'unknown']);
const saveStatuses = new Set(['saved', 'paused', 'unsaved', 'unverified']);
const saveReasons = new Set(['capacity', 'unknown-preference', 'storage-unavailable']);
const recheckFailureCodes = new Set([
  'rejected-key', 'language-unavailable', 'origin-removed', 'timeout', 'missing-profile', 'missing-key', 'unsupported-provider',
  'provider-failed', 'unusable-reply', 'usage-limit', 'rate-limited', 'linkup-usage-limit',
  'automatic-fallback-failed', 'fallback-unavailable', 'check-failed',
]);

function recheckContext(reply, requestedHandle) {
  const origin = summary({ ...reply?.origin, verdict: Verdict.INCONCLUSIVE });
  if (origin.handle !== requestedHandle || !providerStates.has(reply?.provider?.state) ||
      typeof reply.provider.providerId !== 'string' || !reply.provider.providerId ||
      typeof reply.provider.displayName !== 'string' || !reply.provider.displayName.trim() ||
      !fallbackModes.has(reply?.fallback?.mode) || !savingStates.has(reply?.savingStatus)) {
    throw new Error('Invalid recheck context');
  }
  const fallback = { mode: reply.fallback.mode };
  if (reply.fallback.displayName !== undefined) {
    if (typeof reply.fallback.displayName !== 'string' || !reply.fallback.displayName.trim()) {
      throw new Error('Invalid fallback context');
    }
    fallback.displayName = reply.fallback.displayName;
  }
  return {
    ok: true,
    origin: {
      handle: origin.handle,
      ...(origin.claimLanguage && { claimLanguage: origin.claimLanguage }),
      ...(isLanguage(reply.origin.sourceLanguage) && { sourceLanguage: reply.origin.sourceLanguage }),
      ...(origin.responseLanguage && { responseLanguage: origin.responseLanguage }),
      claim: origin.claim,
      completedAt: origin.completedAt,
      ...occurrence(origin),
    },
    provider: {
      providerId: reply.provider.providerId,
      displayName: reply.provider.displayName,
      state: reply.provider.state,
    },
    fallback,
    savingStatus: reply.savingStatus,
  };
}

function recheckReply(reply, operationId, validateCheckResult) {
  if (reply?.operationId !== operationId || typeof reply.submittedClaim !== 'string' ||
      !reply.submittedClaim.trim()) throw new Error('Invalid recheck association');
  const association = { operationId, submittedClaim: reply.submittedClaim };
  if (reply.kind === CheckResultKind.ASSESSMENT) {
    const kind = reply.outcome?.kind;
    if (!['rewrite', 'unclear', 'unsupported', 'multiple-claims', 'unsupported-language', 'language-uncertain'].includes(kind)) {
      throw new Error('Invalid assessment guidance');
    }
    const outcome = { kind };
    if (kind === 'rewrite') {
      if (typeof reply.outcome.text !== 'string' || !reply.outcome.text.trim()) {
        throw new Error('Invalid rewrite');
      }
      outcome.text = reply.outcome.text.trim();
    }
    return { kind: CheckResultKind.ASSESSMENT, ...association, outcome };
  }
  if (reply.kind === CheckResultKind.EVIDENCE) {
    const result = validateCheckResult(reply);
    if (!Number.isFinite(reply.completedAt) || !Number.isFinite(new Date(reply.completedAt).getTime()) ||
        !saveStatuses.has(reply.saveStatus) ||
        (reply.saveReason !== undefined && !saveReasons.has(reply.saveReason))) {
      throw new Error('Invalid fresh result');
    }
    return {
      ...result,
      ...association,
      completedAt: reply.completedAt,
      saveStatus: reply.saveStatus,
      ...(reply.saveReason && { saveReason: reply.saveReason }),
    };
  }
  if (reply.kind === CheckResultKind.FAILURE && recheckFailureCodes.has(reply.code)) {
    const projected = { kind: CheckResultKind.FAILURE, ...association, code: reply.code };
    if (typeof reply.fallbackProfileId === 'string' && reply.fallbackProfileId) {
      projected.fallbackProfileId = reply.fallbackProfileId;
    }
    if (typeof reply.primaryProviderId === 'string' && reply.primaryProviderId) {
      projected.primaryProviderId = reply.primaryProviderId;
    }
    return projected;
  }
  throw new Error('Invalid recheck reply');
}

async function dispatchHistory(message, handleHistory, validateCheckResult) {
  const { type } = message;
  const unavailable = { ok: false, code: 'storage-unavailable' };
  if (!handleHistory) return unavailable;
  const mutation = type === MessageType.HISTORY_DELETE || type === MessageType.HISTORY_CLEAR ||
    type === MessageType.HISTORY_SET_SAVING;
  const invalidReply = mutation ? { ok: false, code: 'uncertain-mutation' } : unavailable;
  try {
    const reply = await handleHistory(message);
    if (type === MessageType.HISTORY_RECHECK_SUBMIT || type === MessageType.HISTORY_RECHECK_FALLBACK) {
      return recheckReply(reply, message.operationId, validateCheckResult);
    }
    if (reply?.ok !== true) {
      return historyErrors.has(reply?.code) ? { ok: false, code: reply.code } : invalidReply;
    }
    switch (type) {
      case MessageType.HISTORY_RECHECK_CONTEXT:
        return recheckContext(reply, message.handle);
      case MessageType.HISTORY_STATUS:
        return ['enabled', 'paused', 'unknown'].includes(reply.status)
          ? { ok: true, status: reply.status } : unavailable;
      case MessageType.HISTORY_SET_SAVING:
        return reply.status === (message.enabled ? 'enabled' : 'paused')
          ? { ok: true, status: reply.status } : invalidReply;
      case MessageType.HISTORY_OPEN: {
        const entry = summary(reply.entry);
        const result = validateCheckResult(reply.entry.result);
        if (entry.handle !== message.handle || result.kind !== CheckResultKind.EVIDENCE ||
            result.verdict !== entry.verdict) return unavailable;
        return { ok: true, entry: { ...entry, result } };
      }
      case MessageType.HISTORY_LIST:
      case MessageType.HISTORY_DELETE:
      case MessageType.HISTORY_CLEAR:
        if (Array.isArray(reply.entries)) return { ok: true, entries: reply.entries.map(summary) };
    }
  } catch {
    // Never forward raw exceptions or malformed storage data.
  }
  return invalidReply;
}

export function createMessageListener({
  extensionId, popupUrl, settingsUrl, getProfileStore, checkClaim, checkFallback, handleSettings,
  historyUrl, handleHistory, validateCheckResult, drafts,
}) {
  return (message, sender, sendResponse) => {
    if (!extensionId || sender?.id !== extensionId || !sender.url) return false;
    if (typeof message?.type === 'string' && message.type.startsWith('draft:')) {
      if (!drafts || sender.url !== popupUrl || !validDraftRequest(message)) return false;
      if (message.type === 'draft:import' && sender.tab) return false;
      drafts(message).then(sendResponse);
      return true;
    }
    if (message && Object.hasOwn(message, 'draft') && (!drafts || sender.url !== popupUrl ||
        ![MessageType.SUBMIT_CLAIM, MessageType.CHECK_FALLBACK].includes(message.type) ||
        !message.claimLanguage || !validAttempt(message.draft))) return false;
    if (message && Object.hasOwn(message, 'language') && !isLanguage(message.language)) return false;
    if (message?.type === MessageType.SUBMIT_CLAIM || message?.type === MessageType.CHECK_FALLBACK ||
        message?.type === MessageType.HISTORY_RECHECK_SUBMIT || message?.type === MessageType.HISTORY_RECHECK_FALLBACK) {
      if (!validChoices(message)) return false;
      if (message.claimLanguage && sender.url === popupUrl) {
        const allowed = ['type', 'claim', 'language', 'draft', ...choiceFields];
        if (message.type === MessageType.CHECK_FALLBACK) allowed.push('profileId', 'primaryProviderId');
        if (Object.keys(message).some(key => !allowed.includes(key))) return false;
      }
    }
    if (message?.type === MessageType.CHECK_CLAIM && choiceFields.some(key => Object.hasOwn(message, key))) return false;
    if (sender.url === popupUrl && message?.type === MessageType.SETUP_STATUS) {
      if (Array.isArray(message) || Object.keys(message).length !== 1) return false;
      Promise.resolve().then(getProfileStore).then(store => store.setupStatus())
        .then(state => sendResponse({ state }), () => sendResponse({ state: 'unknown' }));
      return true;
    }
    const fields = historyFields.get(message?.type);
    if (fields) {
      const popupStatus = sender.url === popupUrl && message.type === MessageType.HISTORY_STATUS;
      if ((!popupStatus && sender.url !== historyUrl) || !validHistoryRequest(message, fields)) return false;
      const request = message.claimLanguage ? { ...message, ...checkChoices(message) } : message;
      dispatchHistory(request, handleHistory, validateCheckResult).then(sendResponse);
      return true;
    }
    if (sender.url === popupUrl &&
        (message?.type === MessageType.CHECK_CLAIM || message?.type === MessageType.SUBMIT_CLAIM)) {
      handleCheck(message.claim, getProfileStore, checkClaim, message.type === MessageType.SUBMIT_CLAIM,
        checkChoices(message), lifecycle(drafts, message.draft))
        .then(sendResponse);
      return true;
    }
    if (sender.url === popupUrl && message?.type === MessageType.CHECK_FALLBACK) {
      handleFallback(message, checkFallback, lifecycle(drafts, message.draft)).then(sendResponse);
      return true;
    }
    if (handleSettings && sender.url === settingsUrl && settingsTypes.has(message?.type)) {
      if (message.type === MessageType.CREATE_FIRST_PROFILE &&
          (Array.isArray(message) || Object.keys(message).length !== 3 ||
           typeof message.providerId !== 'string' || typeof message.apiKey !== 'string')) return false;
      handleSettings(message).then(sendResponse);
      return true;
    }
    return false;
  };
}

async function handleFallback(message, checkFallback, draft) {
  if (!checkFallback ||
      typeof message.claim !== 'string' || !message.claim.trim() ||
      typeof message.profileId !== 'string' || !message.profileId ||
      typeof message.primaryProviderId !== 'string' || !message.primaryProviderId) {
    return { kind: CheckResultKind.FAILURE, code: 'fallback-unavailable' };
  }

  try {
    const outcome = await checkFallback({
      claim: message.claim.trim(),
      ...checkChoices(message),
      profileId: message.profileId,
      primaryProviderId: message.primaryProviderId,
    }, draft?.dispatch);
    return finishCheck(outcome, draft);
  } catch {
    return { kind: CheckResultKind.FAILURE, code: 'check-failed' };
  }
}

async function handleCheck(claim, getProfileStore, checkClaim, assess, choices, draft) {
  if (typeof claim !== 'string' || !claim.trim()) {
    return { kind: CheckResultKind.UNSUPPORTED, reason: 'empty-claim' };
  }

  const deadline = performance.now() + claimTimeoutMs;
  const timeoutResult = { kind: CheckResultKind.FAILURE, code: 'timeout' };
  let timer;
  const timeout = new Promise(resolve => {
    timer = setTimeout(() => resolve(timeoutResult), claimTimeoutMs);
  });
  try {
    const result = await Promise.race([runCheck(), timeout]);
    if (!result?.evidence && performance.now() >= deadline) return timeoutResult;
    return finishCheck(result, draft);
  } catch {
    return { kind: CheckResultKind.FAILURE, code: 'check-failed' };
  } finally {
    clearTimeout(timer);
  }

  async function runCheck() {
    const store = await getProfileStore();
    const profile = await store.getSelectedProfile();
    // The claim, selection, and eventual result belong to this message only.
    if (!checkClaim) {
      return { kind: CheckResultKind.FAILURE, code: 'check-unavailable' };
    }
    const request = { claim: claim.trim(), profile, deadline, ...choices };
    if (assess) {
      request.claim = collapseRepeatedAssertion(request.claim);
      request.assess = true;
    }
    return checkClaim(request, draft?.dispatch);
  }
}
