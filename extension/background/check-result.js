import { isLanguage } from '../response-language.js';
import { CheckResultKind, Verdict } from './messages.js';

const verdicts = new Set(Object.values(Verdict));
export const englishClaimGuidance = 'Enter one factual claim in English. The response language only changes the explanation.';
const unsupportedExplanations = new Map([
  ['opinion', 'This submission expresses an opinion.'],
  ['non-english', englishClaimGuidance],
  ['multiple-claims', 'This submission contains more than one factual claim.'],
]);

export function validateCheckResult(result) {
  if (result?.kind === CheckResultKind.UNSUPPORTED) {
    const explanation = unsupportedExplanations.get(result.reason);
    if (!explanation) throw new Error('Invalid unsupported result.');
    return { kind: CheckResultKind.UNSUPPORTED, reason: result.reason, explanation };
  }

  if (result?.kind !== CheckResultKind.EVIDENCE ||
      !verdicts.has(result.verdict) ||
      typeof result.explanation !== 'string' ||
      !result.explanation.trim() ||
      !Array.isArray(result.citations)) {
    throw new Error('Invalid evidence result.');
  }

  if (result.responseLanguage !== undefined && !isLanguage(result.responseLanguage)) {
    throw new Error('Invalid response language.');
  }
  const { claimLanguage, sourceLanguage, sourceDisclosure } = result;
  const contextual = ['claimLanguage', 'sourceLanguage', 'sourceDisclosure'].some(key => Object.hasOwn(result, key));
  if (contextual && (!isLanguage(claimLanguage) || !isLanguage(sourceLanguage) ||
      !isLanguage(result.responseLanguage) ||
      !['matched', 'other', 'unverified', 'other-unverified'].includes(sourceDisclosure))) {
    throw new Error('Invalid source language context.');
  }
  const citations = result.citations.map(validateCitation).filter(Boolean);
  if ((result.responseLanguage || result.verdict !== Verdict.INCONCLUSIVE) && citations.length === 0) {
    throw new Error('This verdict requires a usable citation.');
  }

  return {
    kind: CheckResultKind.EVIDENCE,
    verdict: result.verdict,
    ...(contextual && { claimLanguage, sourceLanguage, sourceDisclosure }),
    ...(result.responseLanguage && { responseLanguage: result.responseLanguage }),
    explanation: result.explanation.trim(),
    citations,
  };
}

export function validateCitation(citation) {
  if (typeof citation?.url !== 'string') return null;

  const address = citation.url.trim();
  if (!/^https?:\/\/[^/\\\s]/i.test(address)) return null;

  const url = URL.parse(address);
  if (!url || url.username || url.password) return null;

  const title = typeof citation.title === 'string' ? citation.title.trim() : '';
  return { title: title || url.href, url: url.href };
}
