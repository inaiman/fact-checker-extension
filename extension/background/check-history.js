import { validateCheckResult } from './check-result.js';
import { CheckResultKind } from './messages.js';

const historyPrefix = 'completedCheck:';
const historyEntryPrefix = 'completedCheckEntry:';
const latestPointerPrefix = 'completedCheckLatest:';
const completionOrderKey = 'historyCompletionOrder';
const savingKey = 'historySavingEnabled';
const readBatchSize = 64;
const uuidV4Pattern = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

function validCompletedAt(value) {
  return Number.isFinite(value) && Number.isFinite(new Date(value).getTime());
}

function validatedResult(record) {
  if (record?.result?.kind !== CheckResultKind.EVIDENCE) return undefined;
  try {
    return validateCheckResult(record.result);
  } catch {
    return undefined;
  }
}

export function readCompletedCheck(key, record) {
  if (typeof key !== 'string') return undefined;
  if (key.startsWith(historyPrefix)) {
    const claim = key.slice(historyPrefix.length);
    const result = validatedResult(record);
    if (!claim || claim.trim() !== claim || record?.claim !== claim || record.duplicateKey !== claim ||
        !validCompletedAt(record.completedAt) || !result) {
      return undefined;
    }
    return {
      claim, duplicateKey: claim, completedAt: record.completedAt,
      result,
    };
  }

  if (!key.startsWith(historyEntryPrefix)) return undefined;
  const entryId = key.slice(historyEntryPrefix.length);
  const claim = record?.claim;
  const result = validatedResult(record);
  if (!uuidV4Pattern.test(entryId) || ![2, 3, 4].includes(record?.schemaVersion) ||
      (record.schemaVersion === 4) !== Boolean(result?.claimLanguage) ||
      (record.schemaVersion === 3 && !result?.responseLanguage) || record.entryId !== entryId ||
      typeof claim !== 'string' || !claim || claim.trim() !== claim || record.duplicateKey !== claim ||
      !validCompletedAt(record.completedAt) || !Number.isSafeInteger(record.completionOrder) ||
      record.completionOrder < 1 || !result) {
    return undefined;
  }
  return {
    schemaVersion: record.schemaVersion,
    entryId,
    claim,
    duplicateKey: claim,
    completedAt: record.completedAt,
    completionOrder: record.completionOrder,
    result,
  };
}

export function createHistoryStore(local = chrome.storage.local) {
  const pending = new Map();
  const freshOperations = new Map();
  let selections = new Map();
  let tail = Promise.resolve();

  function enqueue(operation) {
    const next = tail.then(operation);
    // Report errors to the caller without blocking subsequent storage operations.
    tail = next.then(() => {}, () => {});
    return next;
  }

  function isHistoryRecordKey(key) {
    return key.startsWith(historyPrefix) || key.startsWith(historyEntryPrefix);
  }

  async function historyKeys() {
    return (await local.getKeys()).filter(isHistoryRecordKey);
  }

  async function historyScopeKeys() {
    return (await local.getKeys()).filter(key => isHistoryRecordKey(key) ||
      key.startsWith(latestPointerPrefix) || key === completionOrderKey);
  }

  function pointerForClaim(claim, value) {
    if (!value || !uuidV4Pattern.test(value.entryId) || !Number.isSafeInteger(value.completionOrder) ||
        value.completionOrder < 1 || Object.keys(value).length !== 2) return undefined;
    return { key: historyEntryPrefix + value.entryId, claim, ...value };
  }

  async function savingStatus(requireStored = false) {
    try {
      const values = await local.get(savingKey);
      if (!requireStored && !Object.hasOwn(values, savingKey)) return 'enabled';
      if (values[savingKey] === true) return 'enabled';
      if (values[savingKey] === false) return 'paused';
    } catch {
      // A failed read cannot establish that saving is enabled.
    }
    return 'unknown';
  }

  async function setSaving(enabled) {
    if (typeof enabled !== 'boolean') return { ok: false, code: 'unknown-preference' };
    try {
      await local.set({ [savingKey]: enabled });
    } catch {
      return { ok: false, code: 'uncertain-mutation' };
    }
    // The default for a missing preference is not proof that a write succeeded.
    const status = await savingStatus(true);
    return status === (enabled ? 'enabled' : 'paused')
      ? { ok: true, status }
      : { ok: false, code: 'uncertain-mutation' };
  }

  async function list(verifiedKeys) {
    if (typeof local.getKeys !== 'function') return { ok: false, code: 'unsupported-browser' };
    const keys = verifiedKeys ?? await historyKeys();
    const previous = new Map();
    for (const [handle, { key, version }] of selections) previous.set(key, { handle, version });
    const next = new Map();
    const entries = [];
    const unavailable = [];
    for (let offset = 0; offset < keys.length; offset += readBatchSize) {
      const batch = keys.slice(offset, offset + readBatchSize);
      const values = await local.get(batch);
      for (const key of batch) {
        if (!Object.hasOwn(values, key)) continue;
        const version = JSON.stringify(values[key]);
        const prior = previous.get(key);
        const handle = prior && prior.version === version ? prior.handle : crypto.randomUUID();
        next.set(handle, { key, version });
        const record = readCompletedCheck(key, values[key]);
        if (record) {
          entries.push({
            handle,
            claim: record.claim,
            completedAt: record.completedAt,
            verdict: record.result.verdict,
            ...(record.result.claimLanguage && { claimLanguage: record.result.claimLanguage }),
            ...(record.result.responseLanguage && { responseLanguage: record.result.responseLanguage }),
            completionOrder: record.completionOrder,
            legacy: !record.schemaVersion,
          });
        } else {
          unavailable.push({ handle, unavailable: unavailable.length + 1 });
        }
      }
    }
    // Only replace the last successful snapshot after every batch has loaded.
    selections = next;
    entries.sort((a, b) => Number(a.legacy) - Number(b.legacy) ||
      (a.legacy ? b.completedAt - a.completedAt || a.claim.localeCompare(b.claim, 'en')
        : b.completionOrder - a.completionOrder));
    for (let start = 0; start < entries.length;) {
      let end = start + 1;
      while (end < entries.length && entries[end].claim === entries[start].claim &&
        entries[end].completedAt === entries[start].completedAt) end++;
      if (end - start > 1) {
        for (let index = start; index < end; index++) {
          const group = { occurrenceIndex: index - start + 1, occurrenceCount: end - start };
          Object.assign(entries[index], group);
          next.get(entries[index].handle).group = group;
        }
      }
      start = end;
    }
    for (const entry of entries) {
      delete entry.completionOrder;
      delete entry.legacy;
    }
    return { ok: true, entries: entries.concat(unavailable) };
  }

  async function currentSelection(handle) {
    const selection = selections.get(handle);
    if (!selection) return undefined;
    const { key, version } = selection;
    const values = await local.get(key);
    if (!Object.hasOwn(values, key) || JSON.stringify(values[key]) !== version) {
      selections.delete(handle);
      return undefined;
    }
    return { key, value: values[key], group: selection.group };
  }

  async function open(handle) {
    const selected = await currentSelection(handle);
    const record = selected && readCompletedCheck(selected.key, selected.value);
    if (!record) return { ok: false, code: 'stale-selection' };
    const { claim, completedAt, result } = record;
    return { ok: true, entry: { handle, claim, completedAt, verdict: result.verdict,
      ...selected.group, result } };
  }

  async function newestOccurrence(claim) {
    const keys = (await local.getKeys()).filter(key => key.startsWith(historyEntryPrefix));
    let newest;
    for (let offset = 0; offset < keys.length; offset += readBatchSize) {
      const batch = keys.slice(offset, offset + readBatchSize);
      const values = await local.get(batch);
      for (const key of batch) {
        const record = readCompletedCheck(key, values[key]);
        if (record?.schemaVersion && record.claim === claim &&
            (!newest || record.completionOrder > newest.completionOrder)) newest = record;
      }
    }
    return newest;
  }

  async function repairLatestPointer(claim) {
    const pointerKey = latestPointerPrefix + claim;
    const newest = await newestOccurrence(claim);
    if (newest) {
      await local.set({ [pointerKey]: {
        entryId: newest.entryId,
        completionOrder: newest.completionOrder,
      } });
    } else {
      await local.remove(pointerKey);
    }
    return newest;
  }

  async function newestSaved(claim) {
    if (typeof local.getKeys !== 'function') {
      const legacyKey = historyPrefix + claim;
      const legacy = await local.get(legacyKey);
      return readCompletedCheck(legacyKey, legacy[legacyKey]);
    }
    const pointerKey = latestPointerPrefix + claim;
    const pointerValues = await local.get(pointerKey);
    const pointer = pointerForClaim(claim, pointerValues[pointerKey]);
    if (pointer) {
      const values = await local.get(pointer.key);
      const record = readCompletedCheck(pointer.key, values[pointer.key]);
      if (record?.schemaVersion && record.claim === claim &&
          record.completionOrder === pointer.completionOrder) return record;
    }

    const newest = await newestOccurrence(claim);
    if (newest) {
      try {
        await local.set({ [pointerKey]: { entryId: newest.entryId, completionOrder: newest.completionOrder } });
      } catch {
        // A pointer is only an accelerator; readable evidence remains authoritative.
      }
      return newest;
    }
    const legacyKey = historyPrefix + claim;
    const legacy = await local.get(legacyKey);
    return readCompletedCheck(legacyKey, legacy[legacyKey]);
  }

  async function removeConfirmed(handle, confirmed, all) {
    if (confirmed !== true) return { ok: false, code: 'uncertain-mutation' };
    if (typeof local.getKeys !== 'function') return { ok: false, code: 'unsupported-browser' };
    let keys;
    let selectedValue;
    try {
      if (all) {
        // Include unreadable records and additions since the last list was shown.
        keys = await historyScopeKeys();
      } else {
        const selected = await currentSelection(handle);
        if (!selected) return { ok: false, code: 'stale-selection' };
        keys = [selected.key];
        selectedValue = selected.value;
      }
    } catch {
      return { ok: false, code: 'storage-unavailable' };
    }

    // Retire confirmed handles even if storage only partially applies the removal.
    if (all) selections.clear();
    else selections.delete(handle);
    try {
      if (keys.length) await local.remove(keys);
      const remaining = all ? await historyScopeKeys() : await historyKeys();
      if (all ? remaining.length > 0 : remaining.includes(keys[0])) {
        return { ok: false, code: 'uncertain-mutation' };
      }
      if (!all && keys[0].startsWith(historyEntryPrefix)) {
        const removed = readCompletedCheck(keys[0], selectedValue);
        if (removed) {
          try {
            const pointerKey = latestPointerPrefix + removed.claim;
            const pointerValue = await local.get(pointerKey);
            const pointer = pointerForClaim(removed.claim, pointerValue[pointerKey]);
            if (pointer?.entryId === removed.entryId) await repairLatestPointer(removed.claim);
          } catch {
            return { ok: false, code: 'uncertain-mutation' };
          }
        }
      }
      return await list(remaining);
    } catch {
      // A retry could remove a replacement record. Require a fresh user decision.
      return { ok: false, code: 'uncertain-mutation' };
    }
  }

  async function saveCompleted(key, completed) {
    const preference = await savingStatus();
    if (preference === 'paused') return { saveStatus: 'paused' };
    if (preference === 'unknown') return { saveStatus: 'unsaved', saveReason: 'unknown-preference' };
    const current = await local.get(key);
    if (current[key] !== undefined) {
      return { saveStatus: 'unsaved', saveReason: 'occupied' };
    }
    try {
      await local.set({ [key]: completed });
      return { saveStatus: 'saved' };
    } catch (error) {
      // A rejected acknowledgement can still follow a committed write.
      const stored = await local.get(key);
      if (stored[key] === undefined) {
        const capacity = error?.name === 'QuotaExceededError' || /quota/i.test(error?.message);
        return { saveStatus: 'unsaved', saveReason: capacity ? 'capacity' : 'storage-unavailable' };
      }
      const record = readCompletedCheck(key, stored[key]);
      return { saveStatus: JSON.stringify(record) === JSON.stringify(completed) ? 'saved' : 'unverified' };
    }
  }

  async function allocateCompletionOrder() {
    let stored;
    try {
      stored = await local.get(completionOrderKey);
    } catch {
      return undefined;
    }
    if (Object.hasOwn(stored, completionOrderKey)) {
      const current = stored[completionOrderKey];
      if (!Number.isSafeInteger(current) || current < 0 || current >= Number.MAX_SAFE_INTEGER) {
        return undefined;
      }
      return current + 1;
    }
    if (typeof local.getKeys !== 'function') return undefined;
    try {
      const keys = await local.getKeys();
      return keys.some(key => key.startsWith(historyEntryPrefix)) ? undefined : 1;
    } catch {
      return undefined;
    }
  }

  async function appendCompleted(claim, result, completedAt = Date.now()) {
    const preference = await savingStatus();
    if (preference === 'paused') return { saveStatus: 'paused' };
    if (preference === 'unknown') return { saveStatus: 'unsaved', saveReason: 'unknown-preference' };

    const completionOrder = await allocateCompletionOrder();
    if (completionOrder === undefined) return { saveStatus: 'unverified' };
    const entryId = crypto.randomUUID();
    const key = historyEntryPrefix + entryId;
    const completed = readCompletedCheck(key, {
      schemaVersion: result.claimLanguage ? 4 : result.responseLanguage ? 3 : 2,
      entryId,
      claim,
      duplicateKey: claim,
      completedAt,
      completionOrder,
      result,
    });
    if (!completed) return { saveStatus: 'unverified' };

    const pointerKey = latestPointerPrefix + claim;
    const pointer = { entryId, completionOrder };
    try {
      const occupied = await local.get(key);
      if (Object.hasOwn(occupied, key)) return { saveStatus: 'unverified' };
      await local.set({
        [key]: completed,
        [pointerKey]: pointer,
        [completionOrderKey]: completionOrder,
      });
      return { saveStatus: 'saved' };
    } catch (error) {
      try {
        const stored = await local.get([key, pointerKey, completionOrderKey]);
        const record = readCompletedCheck(key, stored[key]);
        if (JSON.stringify(record) === JSON.stringify(completed)) return { saveStatus: 'saved' };
        if (Object.hasOwn(stored, key)) return { saveStatus: 'unverified' };
      } catch {
        return { saveStatus: 'unverified' };
      }
      const capacity = error?.name === 'QuotaExceededError' || /quota/i.test(error?.message);
      return { saveStatus: 'unsaved', saveReason: capacity ? 'capacity' : 'storage-unavailable' };
    }
  }

  async function checkWithHistory(claim, deadline, runCheck) {
    // The message listener already trimmed the exact wording sent for checking.
    const key = historyPrefix + claim;
    const timeout = { kind: CheckResultKind.FAILURE, code: 'timeout' };
    // Join successful work even when the result could not be persisted.
    // On failure, only one waiting caller takes over with its own provider and budget.
    while (pending.has(key)) {
      const remaining = deadline - performance.now();
      if (remaining <= 0) return timeout;
      const previous = pending.get(key).catch(() => undefined);
      let timer;
      try {
        const shared = Number.isFinite(remaining) ? await Promise.race([
          previous,
          new Promise(resolve => { timer = setTimeout(resolve, Math.ceil(remaining), timeout); }),
        ]) : await previous;
        if (shared === timeout || performance.now() >= deadline) return timeout;
        if (shared?.evidence) return shared;
      } finally {
        clearTimeout(timer);
      }
    }
    const attempt = run();
    pending.set(key, attempt);
    try {
      return await attempt;
    } finally {
      if (pending.get(key) === attempt) pending.delete(key);
    }

    async function run() {
      const saved = await enqueue(() => newestSaved(claim));
      if (performance.now() >= deadline) return timeout;
      if (saved) return { evidence: saved.result, completedAt: saved.completedAt, acknowledgement: { saveStatus: 'reused' } };

      // Provider work must never hold the worker's storage queue.
      const result = await runCheck();
      if (performance.now() >= deadline) return timeout;
      if (result.kind !== CheckResultKind.EVIDENCE) return result;
      let validated;
      try {
        validated = validateCheckResult(result);
      } catch {
        return { kind: CheckResultKind.FAILURE, code: 'unusable-reply' };
      }
      const completedAt = Date.now();
      if (performance.now() >= deadline) return timeout;
      // Keep the actual mutation queued even after the caller stops waiting.
      const acknowledgement = enqueue(() => {
        if (typeof local.getKeys === 'function') return appendCompleted(claim, validated, completedAt);
        const completed = readCompletedCheck(key, {
          claim, duplicateKey: claim, result: validated, completedAt,
        });
        return completed ? saveCompleted(key, completed) : { saveStatus: 'unverified' };
      })
        .catch(() => ({ saveStatus: 'unverified' }));
      return { evidence: validated, completedAt, acknowledgement };
    }
  }

  function checkFresh(operationId, claim, deadline, runCheck, choices) {
    const existing = freshOperations.get(operationId);
    if (existing) {
      return existing.claim === claim && existing.choices === choices ? existing.promise : Promise.resolve({
        kind: CheckResultKind.FAILURE, code: 'check-failed',
      });
    }
    const promise = run();
    freshOperations.set(operationId, { claim, choices, promise });
    if (freshOperations.size > 256) freshOperations.delete(freshOperations.keys().next().value);
    return promise;

    async function run() {
      const timeout = { kind: CheckResultKind.FAILURE, code: 'timeout' };
      if (performance.now() >= deadline) return timeout;
      const result = await runCheck();
      if (performance.now() >= deadline) return timeout;
      if (result.kind !== CheckResultKind.EVIDENCE) return result;
      let validated;
      try {
        validated = validateCheckResult(result);
      } catch {
        return { kind: CheckResultKind.FAILURE, code: 'unusable-reply' };
      }
      const completedAt = Date.now();
      if (performance.now() >= deadline) return timeout;
      const acknowledgement = enqueue(() => appendCompleted(claim, validated, completedAt))
        .catch(() => ({ saveStatus: 'unverified' }));
      return { evidence: validated, completedAt, acknowledgement };
    }
  }

  return {
    checkWithHistory,
    checkFresh,
    appendCompleted: (claim, result, completedAt) => enqueue(() => appendCompleted(claim, result, completedAt)),
    status: () => enqueue(async () => ({ ok: true, status: await savingStatus() })),
    setSaving: enabled => enqueue(() => setSaving(enabled)),
    list: () => enqueue(list),
    open: handle => enqueue(() => open(handle)),
    deleteEntry: (handle, confirmed) => enqueue(() => removeConfirmed(handle, confirmed, false)),
    clear: confirmed => enqueue(() => removeConfirmed(undefined, confirmed, true)),
  };
}

export function createCheckHistory(local) {
  const { checkWithHistory } = createHistoryStore(local);
  return async (...args) => {
    const outcome = await checkWithHistory(...args);
    if (!outcome.evidence) return outcome;
    await outcome.acknowledgement;
    return outcome.evidence;
  };
}
