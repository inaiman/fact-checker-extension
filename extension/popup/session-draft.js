import { label } from '../localization.js';
// Keep the editable snapshot separate from the normalized claim used for checking.
const guidance = {
  editable: 'outside',
  empty: 'emptySelection',
  long: 'tooLong',
  failed: 'importFailed',
  changed: 'changed',
};

export function mountSessionDraft({ page, claim, controls, language, sendMessage, getContext, updateWarning,
  onDiscard, receiveSelection, onImport, onLock }) {
  const status = page.getElementById('draft-status');
  const discard = page.getElementById('discard-draft');
  const retry = page.getElementById('retry-draft');
  let retryAction;
  let reading = false;
  let context;
  let current;
  let lastTime = 0;
  let generation = 0;
  let reliable = false;
  let copyAdvice = false;
  let resolving;
  const choice = page.getElementById('selection-choice');
  const keep = page.getElementById('keep-draft');
  const replace = page.getElementById('replace-draft');
  let pending;

  function focusIfIdle(target) {
    if (!page.activeElement || page.activeElement === page.body ||
        page.activeElement === keep || page.activeElement === replace) target.focus();
  }

  function lock(value) {
    discard.disabled = value;
    onLock(value);
  }

  keep.addEventListener('click', () => {
    if (!pending) return;
    pending = undefined;
    choice.hidden = true;
    lock(false);
    notice('kept', true);
    claim.focus();
  });
  replace.addEventListener('click', () => {
    if (!pending) return;
    const incoming = pending;
    pending = undefined;
    choice.hidden = true;
    return accept(incoming);
  });

  let feedbackKey;
  function render() {
    if (feedbackKey) label(status, feedbackKey);
    else status.textContent = '';
  }

  function notice(text, saved = false, action) {
    retryAction = action;
    retry.hidden = !action;
    discard.hidden = !current;
    reliable = saved;
    copyAdvice = Boolean(current && !saved && text);
    status.toggleAttribute('data-saving', false);
    feedbackKey = text;
    render();
    updateWarning();
  }

  async function bounded(operation) {
    let timer;
    try {
      return await Promise.race([operation(), new Promise(resolve => { timer = setTimeout(resolve, 1000); })]);
    } catch {
      return undefined;
    } finally {
      clearTimeout(timer);
    }
  }

  function cancelRead() {
    if (!reading && retryAction !== read) return;
    reading = false;
    generation++;
    notice('');
  }

  async function accept({ text, expected }) {
    lock(true);
    const version = ++generation;
    const revision = crypto.randomUUID();
    const stamp = nextStamp(revision);
    const snapshot = { text, language: 'en', sourceChoice: 'match' };
    const reply = await bounded(() => sendMessage({ type: 'draft:import', private: context,
      revision, stamp, expected, snapshot }));
    lock(false);
    if (version !== generation) return;
    if (reply?.status === 'superseded') {
      return read(false, guidance.changed);
    }
    if (reply?.status === 'unavailable') {
      return notice('reopen', false);
    }
    current = { stamp, revision };
    onImport();
    language.value = snapshot.language;
    controls.hydrate(snapshot);
    focusIfIdle(claim);
    if (reply?.status === 'confirmed' && reply.revision === revision) {
      notice('imported', true);
    } else {
      notice('copyDraft');
    }
  }

  async function read(initial = false, feedback) {
    reading = true;
    const version = ++generation;
    resolving = bounded(getContext);
    context = await resolving;
    if (generation !== version) return;
    const [reply, incoming] = typeof context === 'boolean' ? await Promise.all([
      bounded(() => sendMessage({ type: 'draft:read', private: context })),
      initial && receiveSelection ? receiveSelection(context).catch(() => undefined) : undefined,
    ]) : [];
    if (generation !== version) return;
    reading = false;
    if (incoming?.kind === 'guidance') feedback = guidance[incoming.reason];
    if (incoming?.kind === 'selection' && incoming.expected !== reply?.revision) feedback = guidance.changed;
    if (reply?.status === 'empty') {
      if (incoming?.kind === 'selection' && incoming.expected === reply.revision) return accept(incoming);
      if (current) {
        current = undefined;
        onDiscard(false);
      }
      return notice(feedback ?? '');
    }
    if (reply?.status !== 'restored') return notice('restoreFailed', false, read);
    const { snapshot, stamp, revision } = reply;
    current = { stamp, revision };
    lastTime = stamp.time;
    language.value = snapshot.language;
    controls.hydrate(snapshot);
    if (incoming?.kind === 'selection' && incoming.expected === revision) {
      if (snapshot.text !== incoming.text) {
        pending = incoming;
        lock(true);
        choice.hidden = false;
        notice('', true);
        focusIfIdle(keep);
        return;
      }
      focusIfIdle(claim);
    }
    notice(feedback ?? 'draftRestored', true);
  }

  function snapshot() {
    return { text: claim.value, language: language.value, ...controls.snapshot() };
  }

  function removalWarning(message, discarded) {
    notice('removal', false,
      () => write({ ...message, retry: true }, discarded));
  }

  async function write(message, discarded = false) {
    reading = false;
    discard.hidden = !current;
    retry.hidden = true;
    retryAction = undefined;
    if (message.retry && typeof context !== 'boolean') resolving = bounded(getContext);
    const version = ++generation;
    reliable = false;
    if (!current || feedbackKey === 'discarded') {
      feedbackKey = '';
      render();
      copyAdvice = false;
    }
    status.toggleAttribute('data-saving', !copyAdvice);
    updateWarning();
    if (typeof context !== 'boolean') context = await resolving;
    if (version !== generation) return;
    const reply = typeof context === 'boolean' ?
      await bounded(() => sendMessage({ ...message, private: context })) : undefined;
    if (version !== generation) return;
    const removing = message.type === 'draft:clear';
    if (reply?.status === 'superseded') {
      return notice(removing ? 'newer' : 'conflict');
    }
    if (reply?.status !== 'confirmed' || reply.revision !== message.revision) {
      if (removing) return removalWarning(message, discarded);
      return notice('copyDraft', false,
        typeof context !== 'boolean' ? () => {
          resolving = bounded(getContext);
          return write(message);
        } : undefined);
    }
    if (removing) notice(discarded ? 'discarded' : '');
    else notice('kept', true);
  }

  function nextStamp(revision) {
    lastTime = Math.max(lastTime + 0.001, performance.timeOrigin + performance.now());
    return { id: revision, time: lastTime };
  }

  function edit(discarded = false) {
    const revision = crypto.randomUUID();
    const stamp = nextStamp(revision);
    if (!claim.value.trim()) {
      current = undefined;
      controls.forgetOriginal();
      return write({ type: 'draft:clear', stamp, revision }, discarded);
    }
    current = { stamp, revision };
    return write({ type: 'draft:save', ...current, snapshot: snapshot() });
  }

  function submit() {
    generation++;
    notice('');
    if (!current || typeof context !== 'boolean') return;
    return { private: context, stamp: current.stamp, base: current.revision, token: crypto.randomUUID() };
  }

  function recover(attempt) {
    if (!attempt) return edit();
    current = { stamp: attempt.stamp, revision: crypto.randomUUID() };
    return write({ type: 'draft:recover', ...attempt, ...current, snapshot: snapshot() });
  }

  function complete(attempt, { draftStatus, draftRemovalRevision }) {
    current = undefined;
    generation++;
    if (attempt && draftStatus === 'unavailable') {
      removalWarning({ type: 'draft:clear', ...attempt, revision: draftRemovalRevision }, false);
    } else notice('');
  }

  discard.addEventListener('click', () => {
    if (discard.disabled) return;
    onDiscard();
    return edit(true);
  });
  retry.addEventListener('click', () => retryAction?.());
  return {
    ready: read(true), render, cancelRead, edit, submit, recover, complete,
    get reliable() { return reliable; },
    get copyAdvice() { return copyAdvice; },
  };
}
