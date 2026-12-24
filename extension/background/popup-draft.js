import { isLanguage } from '../response-language.js';

const only = (obj, keys) => !!obj && typeof obj === 'object' && !Array.isArray(obj) &&
  Object.keys(obj).every(key => keys.includes(key));
const id = value => typeof value === 'string' && /^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/i.test(value);
const validStamp = stamp => only(stamp, ['id', 'time']) && id(stamp.id) &&
  Number.isFinite(stamp.time) && stamp.time > 0;
const wording = text => typeof text === 'string' && text.trim().length > 0;

function validSnapshot(s) {
  return only(s, ['text', 'sourceChoice', 'language', 'confirmedLanguage', 'original']) &&
    wording(s.text) && (s.sourceChoice === 'match' || isLanguage(s.sourceChoice)) &&
    isLanguage(s.language) && (!('confirmedLanguage' in s) || isLanguage(s.confirmedLanguage)) &&
    (!('original' in s) || wording(s.original));
}

export function validAttempt(a) {
  return only(a, ['private', 'stamp', 'base', 'token']) && typeof a.private === 'boolean' &&
    validStamp(a.stamp) && id(a.base) && id(a.token);
}

export function validDraftRequest(m) {
  if (typeof m.private !== 'boolean') return false;
  const keys = ['type', 'private'];
  if (m.type === 'draft:read') return only(m, keys);
  if (!id(m.revision) || !validStamp(m.stamp)) return false;
  keys.push('revision', 'stamp');
  if (m.type === 'draft:recover') {
    return only(m, [...keys, 'snapshot', 'base', 'token']) && id(m.base) && id(m.token) &&
      validSnapshot(m.snapshot);
  }
  if (m.type === 'draft:clear') {
    return only(m, [...keys, 'retry', 'base', 'token']) && (!('retry' in m) || m.retry === true) &&
      (('base' in m || 'token' in m) ? id(m.base) && id(m.token) : m.revision === m.stamp.id);
  }
  if (m.type === 'draft:import') {
    const s = m.snapshot;
    return only(m, [...keys, 'expected', 'snapshot']) && m.revision === m.stamp.id &&
      (m.expected === null || id(m.expected)) && validSnapshot(s) &&
      only(s, ['text', 'sourceChoice', 'language']) && s.sourceChoice === 'match' &&
      s.language === 'en' && s.text.length <= 4000 && [...s.text].length <= 2000;
  }
  return m.type === 'draft:save' && only(m, [...keys, 'snapshot']) &&
    m.revision === m.stamp.id && validSnapshot(m.snapshot);
}

function validRecord(value) {
  return only(value, ['stamp', 'revision', 'snapshot']) && validStamp(value.stamp) &&
    id(value.revision) && (!('snapshot' in value) || validSnapshot(value.snapshot));
}

// One ordered queue per context. A caller timeout never releases an outstanding write.
export function createDraftStore(storage) {
  const queues = new Map();
  const uncertain = new Map();
  return request => {
    const key = request.private ? 'popupDraft.private' : 'popupDraft.regular';
    const result = (queues.get(key) ?? Promise.resolve()).then(() => apply(key, request))
      .catch(() => ({ status: 'unavailable' }));
    queues.set(key, result.then(() => {}));
    return result;
  };

  async function apply(key, m) {
    const { stamp, revision, snapshot, base, token } = m;
    let value;
    try {
      value = (await storage.get(key))[key];
    } catch {
      // If the read before a mutation failed, don't offer the old text on reopen.
      if (m.type !== 'draft:import' && stamp && stamp.time >= (uncertain.get(key)?.stamp.time ?? 0)) {
        uncertain.set(key, { stamp, revision });
      }
      return { status: 'unavailable' };
    }
    const current = validRecord(value) ? value : undefined;
    if (current && current.stamp.time > uncertain.get(key)?.stamp.time) uncertain.delete(key);
    const guard = uncertain.get(key);
    if (m.type === 'draft:read') {
      if (guard || (value !== undefined && !current)) return { status: 'unavailable' };
      return current?.snapshot ? { status: 'restored', ...current } : { status: 'empty', revision: current?.revision ?? null };
    }

    const previous = guard ?? current;
    const confirmed = { status: 'confirmed', revision };
    const stale = { status: 'superseded' };
    if (m.type === 'draft:import') {
      if (guard || (value !== undefined && !current)) return { status: 'unavailable' };
      if ((current?.revision ?? null) !== m.expected) return stale;
    }
    if (previous && stamp.time < previous.stamp.time) return stale;
    if (m.retry && !guard && !current?.snapshot && current?.revision === revision) return confirmed;
    if (base) {
      // Derived transitions never compete with a different edit of the same age.
      if (previous && stamp.time === previous.stamp.time &&
          previous.revision !== base && previous.revision !== token &&
          !(guard && previous.revision === revision)) return stale;
    } else if (previous) {
      if (previous.revision === revision && !guard) return confirmed;
      if (previous.stamp.id === stamp.id && !(guard && m.retry)) return stale;
      if (m.retry && stamp.time === previous.stamp.time && previous.revision !== revision) return stale;
    }
    const marker = { stamp, revision };
    uncertain.set(key, marker);
    try {
      await storage.set({ [key]: snapshot ? { ...marker, snapshot } : marker });
    } catch {
      return { status: m.type === 'draft:import' ? 'uncertain' : 'unavailable' };
    }
    if (!snapshot) {
      const saved = (await storage.get(key))[key];
      if (!validRecord(saved) || saved.snapshot || saved.revision !== revision) {
        return { status: 'unavailable' };
      }
    }
    uncertain.delete(key);
    return confirmed;
  }
}
