import { t, label as localize, formatNumber, formatDate, readLanguage, useLanguage } from '../localization.js';
import { mountClaimControls, setPassage, unsupportedLanguage, uncertainLanguage } from '../claim-language.js';
import { checkRecovery } from '../check-recovery.js';
import { languageFields, languageNotice, sourceNotice, showExplanation } from '../response-language.js';
import { MessageType, Verdict } from '../background/messages.js';
import { validateCheckResult } from '../background/check-result.js';

await useLanguage(await readLanguage(), document);

const language = document.querySelector('#response-language');
const heading = document.querySelector('h1');
const list = document.querySelector('ol');
const status = document.querySelector('#status');
const retry = document.querySelector('#retry');
const clearAll = document.querySelector('#clear-all');
const savingStatus = document.querySelector('#saving-status');
const savingAction = document.querySelector('#saving-action');
const recheckReview = document.querySelector('#recheck-review');
const recheckOrigin = document.querySelector('#recheck-origin');
const recheckClaim = document.querySelector('#recheck-claim');
const recheckContext = document.querySelector('#recheck-context');
const recheckStatus = document.querySelector('#recheck-status');
const checkAgain = document.querySelector('#check-again');
const recheckFallback = document.querySelector('#recheck-fallback');
const cancelRecheck = document.querySelector('#cancel-recheck');
const cancelRecheckBottom = document.querySelector('#cancel-recheck-bottom');
const freshResult = document.querySelector('#fresh-result');
const freshResultTitle = document.querySelector('#fresh-result-title');
const originRemovedDialog = document.querySelector('#origin-removed');
function occurrence(entry) {
  const date = formatDate(entry.completedAt);
  return entry.occurrenceCount ? t('whichEntry', {
    date, index: formatNumber(entry.occurrenceIndex), count: formatNumber(entry.occurrenceCount),
  }) : t('when', {date});
}
const verdicts = new Map([
  [Verdict.SUPPORTED, t('supported')],
  [Verdict.CONTRADICTED, t('contradicted')],
  [Verdict.INCONCLUSIVE, t('inconclusive')],
]);

let revision = 0;
let busy = true;
let removing = false;
let confirmation;
let feedback = '';
const pendingDetails = new Set();
let review;
const controls = mountClaimControls(id => document.querySelector('#' + id), recheckClaim, recheckStatus, changeLanguage);

let savingState = 'unknown';
let savingRevision = 0;
let changingSaving = false;
let refreshAfterChange = false;

function showSaving(state, failure = '') {
  savingState = state;
  const paused = state === 'paused';
  const known = paused || state === 'enabled';
  localize(savingStatus, known ? (paused ? 'pauseNotice' : 'saving') : failure || 'noPreference');
  localize(savingAction, known ? (paused ? 'resume' : 'pause') : 'retrySaving');
  savingAction.setAttribute('aria-disabled', 'false');
}

async function refreshSaving() {
  if (changingSaving) {
    refreshAfterChange = true;
    return;
  }
  const request = ++savingRevision;
  savingAction.setAttribute('aria-disabled', 'true');
  try {
    const reply = await chrome.runtime.sendMessage({ type: MessageType.HISTORY_STATUS });
    if (request !== savingRevision) return;
    const state = reply?.ok && ['enabled', 'paused'].includes(reply.status) ? reply.status : 'unknown';
    showSaving(state);
  } catch {
    if (request === savingRevision) showSaving('unknown');
  }
}

savingAction.addEventListener('click', async () => {
  if (changingSaving || savingAction.getAttribute('aria-disabled') === 'true') return;
  if (savingState === 'unknown') return refreshSaving();
  const enabled = savingState === 'paused';
  const desired = enabled ? 'enabled' : 'paused';
  changingSaving = true;
  savingAction.setAttribute('aria-disabled', 'true');
  localize(savingStatus, enabled ? 'resuming' : 'pausing');
  try {
    const reply = await chrome.runtime.sendMessage({ type: MessageType.HISTORY_SET_SAVING, enabled });
    if (!reply?.ok || reply.status !== desired) throw new Error('Preference not verified');
    showSaving(desired);
  } catch {
    showSaving('unknown', 'unconfirmedPreference');
  } finally {
    changingSaving = false;
    if (refreshAfterChange) {
      refreshAfterChange = false;
      await refreshSaving();
    }
  }
});

function setBusy(value) {
  busy = value;
  list.setAttribute('aria-busy', String(value));
  clearAll?.setAttribute('aria-disabled', String(value));
  for (const item of list.children) {
    item.querySelector('.delete-entry')?.setAttribute('aria-disabled', String(value));
  }
  if (confirmation) {
    const { dialog, submit } = confirmation;
    if (value && document.activeElement === submit) dialog.querySelector('[value="cancel"]').focus();
    submit.disabled = value;
  }
}

function dismiss() {
  const { dialog, trigger } = confirmation;
  confirmation = undefined;
  dialog.close();
  trigger.focus();
}

async function removeConfirmed(entry) {
  removing = true;
  setBusy(true);
  status.textContent = entry ? t('deleting') : t('clearing');
  try {
    const reply = await chrome.runtime.sendMessage(entry
      ? { type: MessageType.HISTORY_DELETE, handle: entry.handle, confirmed: true }
      : { type: MessageType.HISTORY_CLEAR, confirmed: true });
    if (reply?.ok && Array.isArray(reply.entries)) {
      feedback = entry ? t('deleted') : t('cleared');
    } else if (reply?.code === 'stale-selection') {
      feedback = t('entryChanged');
    } else {
      feedback = t('unconfirmedRemoval');
    }
  } catch {
    feedback = t('unconfirmedRemoval');
  } finally {
    removing = false;
    // Reconcile notifications received during the mutation with a read only.
    await loadHistory();
  }
}

function confirmRemoval(trigger, entry) {
  if (busy || confirmation || list.hidden) return;
  const dialog = document.querySelector(entry ? '#delete-entry' : '#clear-history');
  const submit = dialog.querySelector(entry ? '[value="delete"]' : '[value="clear"]');
  if (entry) {
    const target = document.querySelector('#delete-target');
    const date = document.querySelector('#delete-date');
    if (entry.unavailable) {
      target.removeAttribute('lang');
      target.removeAttribute('dir');
    } else setPassage(target, entry.claimLanguage);
    target.textContent = entry.unavailable ? t('unavailableEntry', {n: formatNumber(entry.unavailable)}) : entry.claim;
    date.textContent = entry.unavailable ? '' : formatDate(entry.completedAt);
  }
  confirmation = { dialog, trigger, entry, submit };
  submit.disabled = false;
  dialog.onkeydown = event => {
    if (event.key !== 'Tab' || event.ctrlKey || event.altKey || event.metaKey) return;
    const cancel = dialog.querySelector('[value="cancel"]');
    const first = entry ? document.querySelector('#delete-target') : cancel;
    const last = submit.disabled ? cancel : submit;
    if (event.target !== (event.shiftKey ? first : last)) return;
    event.preventDefault();
    (event.shiftKey ? last : first).focus();
  };
  dialog.oncancel = event => {
    event.preventDefault();
    dismiss();
  };
  dialog.onsubmit = event => {
    event.preventDefault();
    if (confirmation?.dialog !== dialog) return;
    const confirmed = event.submitter === submit && !busy;
    dismiss();
    if (confirmed) removeConfirmed(entry);
  };
  dialog.showModal();
}

// A neighboring occurrence may disappear while this row stays focused.
const refreshNames = new WeakMap();

function addDelete(item, entry) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'delete-entry';
  localize(button, 'remove');
  button.setAttribute('aria-haspopup', 'dialog');
  button.setAttribute('aria-disabled', String(busy));
  if (entry.unavailable) {
    button.setAttribute('aria-label', t('deleteUnavailable', { n: formatNumber(entry.unavailable) }));
  }
  button.addEventListener('click', () => confirmRemoval(button, entry));
  item.append(button);
  return button;
}

function savingDescription(state) {
  if (state === 'enabled') return t('saving');
  if (state === 'paused') return t('pauseState');
  return t('unknownState');
}

function fallbackDescription(fallback) {
  if (fallback.mode === 'automatic') return t('autoFallback', {name: fallback.displayName});
  if (fallback.mode === 'manual') return t('manualFallback', {name: fallback.displayName});
  return t('noFallback');
}

function setReviewPending(pending) {
  if (!review) return;
  review.pending = pending;
  checkAgain.setAttribute('aria-disabled', String(pending));
  recheckClaim.disabled = pending;
  language.disabled = pending;
  controls?.pending(pending);
  recheckFallback.disabled = pending;
  cancelRecheck.setAttribute('aria-disabled', String(pending));
  cancelRecheckBottom?.setAttribute('aria-disabled', String(pending));
}

function closeReview() {
  if (!review || review.pending) return;
  const { trigger, scrollY } = review;
  review = undefined;
  recheckReview.hidden = true;
  freshResult.hidden = true;
  recheckStatus.textContent = '';
  trigger.focus({ preventScroll: true });
  window.scrollTo(0, scrollY);
}

async function openReview(trigger, entry) {
  if (review?.pending) return;
  const scrollY = window.scrollY;
  localize(recheckStatus, 'opening');
  try {
    const reply = await chrome.runtime.sendMessage({
      type: MessageType.HISTORY_RECHECK_CONTEXT,
      handle: entry.handle,
    });
    if (!reply?.ok || reply.origin?.handle !== entry.handle) {
      feedback = t('gone');
      await loadHistory();
      return;
    }
    review = { trigger, entry, origin: reply.origin, scrollY, pending: false, revision: 0 };
    recheckReview.hidden = false;
    freshResult.hidden = true;
    recheckFallback.hidden = true;
    recheckOrigin.textContent = [
      occurrence(reply.origin),
      t('originalLanguage', {name: t(reply.origin.responseLanguage ?? 'en')}),
      reply.origin.sourceLanguage && t('originalSources', {name: t(reply.origin.sourceLanguage)}),
    ].filter(Boolean).join(' · ');
    language.value = 'en';
    recheckClaim.value = reply.origin.claim;
    controls?.reset();
    recheckContext.textContent = [
      t('providerState', {
        name: reply.provider.providerId === 'unavailable' ? t('providerGeneric') : reply.provider.displayName,
        state: t(({ready:'readyState', 'missing-profile':'missingProfile', 'missing-key':'missingKey'})[reply.provider.state] ?? 'unavailable'),
      }),
      fallbackDescription(reply.fallback),
      savingDescription(reply.savingStatus),
    ].join(' · ');
    localize(recheckStatus, 'reviewBefore');
    recheckClaim.focus();
  } catch {
    localize(recheckStatus, 'reviewFailed');
  }
}

function addRecheck(item, entry) {
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'recheck-entry';
  localize(button, 'recheck');
  button.addEventListener('click', () => openReview(button, entry));
  item.append(button);
  return button;
}

function renderSources(sources, citations, emptyMessage) {
  sources.replaceChildren();
  if (!citations.length) sources.textContent = emptyMessage;
  for (const [index, citation] of citations.entries()) {
    const link = document.createElement('a');
    link.dir = 'auto';
    link.href = citation.url;
    link.textContent = citation.title;
    link.dataset.reference = '[' + formatNumber(index + 1) + ']';
    link.setAttribute('aria-label', t('source', {number: formatNumber(index + 1), title: citation.title}));
    link.target = '_blank';
    link.rel = 'noopener noreferrer';
    sources.append(link);
  }
}

function renderFresh(reply) {
  const result = validateCheckResult(reply);
  setPassage(document.querySelector('#fresh-claim'), result.claimLanguage);
  document.querySelector('#fresh-claim').textContent = reply.submittedClaim;
  const time = document.querySelector('#fresh-date');
  time.dateTime = new Date(reply.completedAt).toISOString();
  time.textContent = formatDate(reply.completedAt);
  document.querySelector('#fresh-verdict').textContent = verdicts.get(result.verdict);
  showExplanation(document.querySelector('#fresh-explanation'), result);
  renderSources(document.querySelector('#fresh-sources'), result.citations,
    t('noCitations'));
  const save = document.querySelector('#fresh-save-status');
  save.textContent = reply.saveStatus === 'saved' ? t('freshSaved')
    : reply.saveStatus === 'paused' ? t('freshPaused')
      : reply.saveStatus === 'unverified' ? t('freshUnknown')
        : t('freshUnsaved');
  save.textContent += ' ' + languageNotice(result, language.value) + ' ' + sourceNotice(result);
  language.value = 'en';
  controls?.reset();
  freshResult.hidden = false;
  freshResultTitle.focus();
}

async function submitReview(continueAfterRemoval = false) {
  if (!review || review.pending || checkAgain.getAttribute('aria-disabled') === 'true') return;
  const claim = recheckClaim.value;
  if (!claim.trim()) {
    localize(recheckStatus, 'enterAgain');
    recheckClaim.focus();
    return;
  }
  const operationId = crypto.randomUUID();
  const revision = ++review.revision;
  delete review.fallback;
  recheckFallback.hidden = true;
  let focusClaimAfterPending = false;
  setReviewPending(true);
  freshResult.hidden = true;
  localize(recheckStatus, 'checkingAgain');
  try {
    const choices = controls ? await controls.resolve() : {};
    if (!choices) return;
    const reply = await chrome.runtime.sendMessage({
      type: MessageType.HISTORY_RECHECK_SUBMIT,
      ...choices,
      ...languageFields(language),
      handle: review.origin.handle,
      claim,
      operationId,
      continueAfterRemoval,
    });
    if (!review || revision !== review.revision || operationId !== reply?.operationId) return;
    if (reply.kind === 'evidence') {
      recheckFallback.hidden = true;
      renderFresh(reply);
      localize(recheckStatus, 'freshComplete');
    } else if (reply.kind === 'assessment') {
      if (reply.outcome.kind === 'rewrite') {
        if (controls) controls.suggest(reply.outcome.text);
        else recheckClaim.value = reply.outcome.text;
        localize(recheckStatus, 'suggested');
        focusClaimAfterPending = true;
      } else {
        if (reply.outcome.kind === 'language-uncertain') controls?.clarify();
        const guidance = new Map([
          ['unclear', t('clarify')],
          ['unsupported', t('opinion')],
          ['unsupported-language', t(unsupportedLanguage)],
          ['language-uncertain', t(uncertainLanguage)],
          ['multiple-claims', t('oneClaim')],
        ]);
        recheckStatus.textContent = guidance.get(reply.outcome.kind) ?? t('reviewRetry');
        focusClaimAfterPending = reply.outcome.kind !== 'language-uncertain';
      }
    } else {
      if (reply?.code === 'origin-removed') {
        localize(recheckStatus, 'originGone');
        originRemovedDialog.showModal();
      } else {
        recheckStatus.textContent = checkRecovery(reply?.code,
          t('checkFailed'), language.value)[0];
        if (reply?.fallbackProfileId && reply?.primaryProviderId) {
          review.fallback = {
            choices,
            claim: reply.submittedClaim,
            profileId: reply.fallbackProfileId,
            primaryProviderId: reply.primaryProviderId,
          };
          recheckFallback.hidden = false;
        }
      }
    }
  } catch {
    if (review && revision === review.revision) {
      localize(recheckStatus, 'checkFailed');
    }
  } finally {
    if (review && revision === review.revision) {
      setReviewPending(false);
      if (focusClaimAfterPending) recheckClaim.focus();
    }
  }
}

async function submitFallback() {
  if (!review?.fallback || review.pending) return;
  const fallback = review.fallback;
  review.fallback = undefined;
  recheckFallback.hidden = true;
  const operationId = crypto.randomUUID();
  const revision = ++review.revision;
  setReviewPending(true);
  localize(recheckStatus, 'checkingFallback');
  try {
    const reply = await chrome.runtime.sendMessage({
      type: MessageType.HISTORY_RECHECK_FALLBACK,
      ...fallback.choices,
      ...languageFields(language),
      operationId,
      claim: fallback.claim,
      profileId: fallback.profileId,
      primaryProviderId: fallback.primaryProviderId,
    });
    if (!review || revision !== review.revision || reply?.operationId !== operationId) return;
    if (reply.kind === 'evidence') {
      renderFresh(reply);
      localize(recheckStatus, 'fallbackDone');
    } else {
      recheckStatus.textContent = checkRecovery(reply?.code,
        t('fallbackError'), language.value)[0];
    }
  } catch {
    if (review && revision === review.revision) localize(recheckStatus, 'fallbackIncomplete');
  } finally {
    if (review && revision === review.revision) setReviewPending(false);
  }
}

if (originRemovedDialog) {
  const discard = originRemovedDialog.querySelector('[value="discard"]');
  const proceed = originRemovedDialog.querySelector('[value="continue"]');
  originRemovedDialog.oncancel = event => {
    event.preventDefault();
    originRemovedDialog.close();
    discard.focus();
  };
  originRemovedDialog.onkeydown = event => {
    if (event.key !== 'Tab') return;
    if (!event.shiftKey && event.target === proceed) {
      event.preventDefault();
      discard.focus();
    } else if (event.shiftKey && event.target === discard) {
      event.preventDefault();
      proceed.focus();
    }
  };
  originRemovedDialog.onsubmit = event => {
    event.preventDefault();
    originRemovedDialog.close();
    if (event.submitter === proceed) submitReview(true);
    else closeReview();
  };
}

cancelRecheck?.addEventListener('click', closeReview);
cancelRecheckBottom?.addEventListener('click', closeReview);
checkAgain?.addEventListener('click', () => submitReview(false));
recheckFallback?.addEventListener('click', submitFallback);
language.addEventListener('change', changeLanguage);
function changeLanguage() {
  if (!review || review.pending) return;
  delete review.fallback;
  recheckFallback.hidden = true;
  localize(recheckStatus, 'recheckOnly');
}
recheckClaim?.addEventListener('input', () => {
  if (!review) return;
  review.revision++;
  controls?.update();
  freshResult.hidden = true;
  recheckFallback.hidden = true;
  delete review.fallback;
  localize(recheckStatus, 'draftUpdated');
});

function renderDetails(panel, result, button) {
  const section = document.querySelector('#saved-details').content.firstElementChild.cloneNode(true);
  showExplanation(section.querySelector('p'), result);
  if (result.sourceLanguage) {
    const notice = document.createElement('p');
    notice.textContent = sourceNotice(result);
    section.insertBefore(notice, section.querySelector('div'));
  }
  renderSources(section.querySelector('div'), result.citations,
    t('noSavedSources'));
  panel.replaceChildren(section);
  if (document.activeElement === button) section.querySelector('h3').focus();
}

function addDisclosure(item, entry) {
  const button = document.createElement('button');
  button.type = 'button';
  const panel = document.createElement('div');
  panel.className = 'details';
  panel.id = 'details-' + entry.handle;
  button.setAttribute('aria-controls', panel.id);
  item.append(button, panel);
  let returnY;

  function setExpanded(expanded) {
    panel.hidden = !expanded;
    button.setAttribute('aria-expanded', String(expanded));
    localize(button, expanded ? 'hideDetails' : 'showDetails');
    refreshNames.get(item)?.();
  }

  setExpanded(false);
  function cancelPending() {
    setExpanded(false);
    panel.replaceChildren();
    pendingDetails.delete(cancelPending);
  }
  button.addEventListener('click', async () => {
    if (!panel.hidden) {
      cancelPending();
      button.focus({ preventScroll: true });
      window.scrollTo(0, returnY);
      await loadHistory();
      return;
    }
    returnY = window.scrollY;
    setExpanded(true);
    const message = document.createElement('p');
    message.setAttribute('role', 'status');
    panel.replaceChildren(message);
    localize(message, 'loading');
    pendingDetails.add(cancelPending);
    try {
      const reply = await chrome.runtime.sendMessage({ type: MessageType.HISTORY_OPEN, handle: entry.handle });
      if (!message.isConnected) return;
      pendingDetails.delete(cancelPending);
      if (reply?.code === 'stale-selection') {
        await loadHistory();
        return;
      }
      if (!reply?.ok || reply.entry.handle !== entry.handle) throw new Error('Unavailable check');
      const result = validateCheckResult(reply.entry.result);
      if (result.verdict !== entry.verdict) throw new Error('Unexpected verdict');
      renderDetails(panel, result, button);
    } catch {
      if (!message.isConnected) return;
      pendingDetails.delete(cancelPending);
      localize(message, 'openFailed');
    }
  });
  return button;
}

function row(entry) {
  const item = document.createElement('li');
  item.dataset.handle = entry.handle;
  const title = document.createElement('h2');
  item.append(title);
  if (entry.unavailable) {
    item.dataset.unavailable = String(entry.unavailable);
    title.textContent = t('unavailableEntry', {n: formatNumber(entry.unavailable)});
    const reason = document.createElement('p');
    localize(reason, 'unreadable');
    item.append(reason);
    addDelete(item, entry);
    return item;
  }

  setPassage(title, entry.claimLanguage);
  title.textContent = entry.claim;
  const time = document.createElement('time');
  time.dateTime = new Date(entry.completedAt).toISOString();
  time.textContent = formatDate(entry.completedAt);
  const label = document.createElement('span');
  label.className = entry.verdict;
  label.textContent = verdicts.get(entry.verdict) + ' · ' + t(entry.responseLanguage ?? 'en');
  item.append(time, label);
  const details = addDisclosure(item, entry);
  const recheck = addRecheck(item, entry);
  const remove = addDelete(item, entry);
  let current = entry;
  refreshNames.set(item, (latest = current) => {
    current = latest;
    const values = { claim: current.claim, when: occurrence(current) };
    details.setAttribute('aria-label', t('detailsAction', { ...values, action: details.textContent }));
    recheck.setAttribute('aria-label', t('recheckAction', values));
    remove.setAttribute('aria-label', t('deleteAction', values));
  });
  return item;
}

function focusWithStatus(target) {
  // Focus changes can interrupt a simultaneous live-region announcement.
  target.setAttribute('aria-describedby', 'status');
  target.addEventListener('blur', () => target.removeAttribute('aria-describedby'), { once: true });
  target.focus();
}

function clearRows() {
  if (confirmation) dismiss();
  if (document.activeElement === clearAll || list.contains(document.activeElement)) focusWithStatus(heading);
  if (clearAll) clearAll.hidden = true;
  list.hidden = true;
  list.replaceChildren();
}

async function loadHistory() {
  if (removing) return;
  const request = ++revision;
  for (const cancel of pendingDetails) cancel();
  if (list.hidden) localize(status, 'loadingHistory');
  if (document.activeElement === retry) focusWithStatus(heading);
  retry.hidden = true;
  setBusy(true);
  try {
    const response = await chrome.runtime.sendMessage({ type: MessageType.HISTORY_LIST });
    if (request !== revision) return;
    if (response?.code === 'unsupported-browser') {
      localize(status, 'updateChrome');
      clearRows();
      return;
    }
    if (!response?.ok || !Array.isArray(response.entries)) throw new Error('History unavailable');
    const { entries } = response;
    const old = Array.from(list.children);
    const existing = new Map(old.map(item => [item.dataset.handle, item]));
    const handles = new Set(entries.map(entry => entry.handle));
    const target = confirmation?.entry;
    if (target && !entries.some(entry => entry.handle === target.handle &&
        entry.unavailable === target.unavailable)) {
      dismiss();
      feedback = t('cancelled');
    }
    if (!entries.length && confirmation) dismiss();
    const selected = old.find(item => item.contains(document.activeElement));
    const lostFocus = selected && !handles.has(selected.dataset.handle);
    const lostDetail = old.some(item => !handles.has(item.dataset.handle) &&
      item.querySelector('[aria-expanded="true"]'));
    const notice = feedback || (lostFocus || lostDetail ? t('lost') : '');
    if (!entries.length) {
      status.textContent = notice + t('emptyHistory');
      clearRows();
      feedback = '';
      return;
    }

    // Keep unchanged disclosures and their keyboard focus across refreshes.
    for (const item of old) {
      if (!handles.has(item.dataset.handle)) item.remove();
    }
    const missing = entries.filter(entry => entry.unavailable).length;
    const count = entries.length - missing;
    const summary = count ? t(count === 1 ? 'single' : 'many', {n: formatNumber(count)}) : '';
    status.textContent = notice + [summary, missing ? t('missingCount', {n: formatNumber(missing)}) : ''].filter(Boolean).join(' · ');
    if (lostFocus) {
      const index = old.indexOf(selected);
      const neighbors = old.slice(index + 1).concat(old.slice(0, index).reverse());
      const next = neighbors.find(item => item.isConnected && item.querySelector('button'));
      focusWithStatus(next?.querySelector('button') ?? heading);
    }
    const batchSize = 40;
    list.hidden = false;
    for (let i = 0; i < entries.length; i += batchSize) {
      if (i) await new Promise(resolve => setTimeout(resolve, 0));
      if (request !== revision) return;
      for (let j = i; j < Math.min(i + batchSize, entries.length); j++) {
        const entry = entries[j];
        let item = existing.get(entry.handle);
        if (entry.unavailable && item && item.dataset.unavailable !== String(entry.unavailable)) {
          item.remove();
          item = null;
        }
        item ??= row(entry);
        refreshNames.get(item)?.(entry);
        if (item !== list.children[j]) list.insertBefore(item, list.children[j] ?? null);
      }
    }
    feedback = '';
    if (clearAll) clearAll.hidden = false;
    retry.hidden = !missing;
  } catch {
    if (request !== revision) return;
    localize(status, 'historyFailed');
    clearRows();
    retry.hidden = false;
  } finally {
    if (request === revision) setBusy(false);
  }
}

heading.focus();
clearAll?.addEventListener('click', () => confirmRemoval(clearAll));
retry.addEventListener('click', loadHistory);
window.addEventListener('focus', () => Promise.all([refreshSaving(), loadHistory()]));
chrome.runtime.onMessage.addListener((message, sender) => {
  if (sender.id !== chrome.runtime.id || sender.tab) return;
  if (message?.type === 'history:saving-invalidated') refreshSaving();
  if (message?.type === 'history:invalidated') loadHistory();
});
refreshSaving();
loadHistory();
