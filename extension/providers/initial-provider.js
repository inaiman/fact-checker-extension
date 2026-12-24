import { createClaimQuery, evidenceInstruction, parseClaimAnswer } from './claim-provider.js';

const endpoint = 'https://api.exa.ai/answer';
const requestTimeoutMs = 10_000;

export class ExaRequestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

export async function checkClaimWithExa({ claim, apiKey, language, sourceLanguage, timeoutMs = requestTimeoutMs }, fetchRequest = globalThis.fetch) {
  const body = language === undefined ? { query: createClaimQuery(claim) }
    : { query: claim, systemPrompt: evidenceInstruction(language, sourceLanguage) };
  const payload = await requestExa(body, apiKey, timeoutMs, fetchRequest);
  const citations = Array.isArray(payload?.citations) ? payload.citations : [];
  const result = parseClaimAnswer(
    payload?.answer,
    citations.map(citation => ({ title: citation?.title, url: citation?.url })),
    () => new ExaRequestError('unusable-reply', 'Exa returned an unusable answer.'),
    language,
  );
  if (result.kind === 'failure') throw new ExaRequestError(result.code, 'Language unavailable.');
  return result;
}

export async function requestExa(body, apiKey, timeoutMs, fetchRequest = globalThis.fetch) {
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchRequest(endpoint, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'x-api-key': apiKey },
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
  } catch {
    if (signal.aborted) throw new ExaRequestError('timeout', 'Exa request timed out.');
    throw new ExaRequestError('provider-failed', 'Exa request failed.');
  }
  if (response.status === 401 || response.status === 403) {
    throw new ExaRequestError('rejected-key', 'Exa request failed.');
  }
  if (response.status === 402) {
    throw new ExaRequestError('usage-limit', 'Exa request failed.');
  }
  if (response.status === 429) {
    throw new ExaRequestError('rate-limited', 'Exa request failed.');
  }
  if (!response.ok) throw new ExaRequestError('provider-failed', 'Exa request failed.');

  const payload = await response.json().catch(() => null);
  if (signal.aborted) throw new ExaRequestError('timeout', 'Exa request timed out.');
  return payload;
}
