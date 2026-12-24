import { createClaimQuery, evidenceInstruction, parseClaimAnswer } from './claim-provider.js';
import { validateCitation } from '../background/check-result.js';

const endpoint = 'https://api.linkup.so/v1/search';
const requestTimeoutMs = 10_000;

export class LinkupRequestError extends Error {
  constructor(code, message) {
    super(message);
    this.code = code;
  }
}

// Linkup can put the same source in its structured list, a private citation
// token, or a Markdown link. Keep structured sources first, then append new
// validated inline destinations in reading order.
function normalizeAnswer(payload) {
  const citations = [];
  const positions = new Map();
  function reference(title, url) {
    const citation = validateCitation({ title, url });
    if (!citation) return '';
    if (!positions.has(citation.url)) {
      positions.set(citation.url, citations.push(citation));
    }
    return '[' + positions.get(citation.url) + ']';
  }

  if (Array.isArray(payload?.sources)) {
    for (const source of payload.sources) reference(source?.name, source?.url);
  }
  const answer = payload?.answer;
  if (typeof answer !== 'string') return { answer, citations };

  // Restrict parsing to provider citation syntax. Never render arbitrary HTML
  // or Markdown, and never infer a destination from opaque turn/search IDs.
  const markup = /\uE200cite\uE202([^\uE200\uE201]*)\uE201|\[([^\[\]\r\n]*)\]\(((?:[^\s()]|\([^()\s]*\))+)\)/gu;
  const prose = answer.replace(markup, '').replace(/^\s*(supported|contradicted|inconclusive)[.:]/i, '');
  if (!/\p{L}/u.test(prose)) return { answer: '', citations };
  const cleaned = answer.replace(markup, (_, token, label, url) => {
    if (token !== undefined) {
      return token.split('\uE202').map(value => reference('', value)).join('');
    }
    return [label.trim(), reference(label, url)].filter(Boolean).join(' ');
  }).replace(/[ \t]+([.,;:!?])/g, '$1').replace(/[ \t]{2,}/g, ' ').trim();
  return { answer: cleaned, citations };
}

export async function checkClaimWithLinkup(
  { claim, apiKey, language, sourceLanguage, timeoutMs = requestTimeoutMs },
  fetchRequest = globalThis.fetch,
) {
  const sources = 'Prefer directly relevant, publicly accessible primary sources and official announcements. Avoid obsolete or restricted links and unrelated studies. Never invent URLs.';
  const payload = await requestLinkup({
    q: language === undefined ? sources + '\n' + createClaimQuery(claim)
      : (sourceLanguage ? 'Claim: ' + JSON.stringify(claim) : claim) + '\n' +
        evidenceInstruction(language, sourceLanguage) + ' ' + sources,
    depth: 'standard',
    outputType: 'sourcedAnswer',
    maxResults: 3,
  }, apiKey, timeoutMs, fetchRequest);
  const { answer, citations } = normalizeAnswer(payload);
  const result = parseClaimAnswer(
    answer,
    citations,
    () => new LinkupRequestError('unusable-reply', 'Linkup returned an unusable answer.'),
    language,
  );
  if (result.kind === 'failure') throw new LinkupRequestError(result.code, 'Language unavailable.');
  return result;
}

export async function requestLinkup(body, apiKey, timeoutMs, fetchRequest = globalThis.fetch) {
  const signal = AbortSignal.timeout(timeoutMs);
  let response;
  try {
    response = await fetchRequest(endpoint, {
      method: 'POST',
      headers: { Authorization: 'Bearer ' + apiKey, 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'omit',
      redirect: 'error',
      signal,
    });
  } catch {
    if (signal.aborted) throw new LinkupRequestError('timeout', 'Linkup request timed out.');
    throw new LinkupRequestError('provider-failed', 'Linkup request failed.');
  }
  if (response.status === 401 || response.status === 403) {
    throw new LinkupRequestError('rejected-key', 'Linkup request failed.');
  }
  // Linkup documents 429 for either rate limiting or insufficient credits.
  if (response.status === 402 || response.status === 429) {
    throw new LinkupRequestError('linkup-usage-limit', 'Linkup request failed.');
  }
  if (!response.ok) throw new LinkupRequestError('provider-failed', 'Linkup request failed.');

  const payload = await response.json().catch(() => null);
  if (signal.aborted) throw new LinkupRequestError('timeout', 'Linkup request timed out.');
  return payload;
}
