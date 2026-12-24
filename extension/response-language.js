import { t } from './localization.js';
export const languageNames = Object.freeze({ en: 'English', he: 'Hebrew', ru: 'Russian' });

export function isLanguage(value) {
  return typeof value === 'string' && Object.hasOwn(languageNames, value);
}

export function languageFields(select) {
  return select ? { language: select.value } : {};
}

export function languageFailure(requested) {
  return t(requested === 'en' ? 'languageFailure' : 'chooseEnglish');
}

export function languageNotice(result, requested, reused = false) {
  const actual = result.responseLanguage ?? 'en';
  if (actual === requested) return t('responseNotice', {actual: t(actual)});
  return t(reused ? 'savedIn' : 'instead', { actual: t(actual), requested: t(requested) });
}

export function showExplanation(element, result) {
  element.lang = result.responseLanguage ?? 'en';
  element.dir = element.lang === 'he' ? 'rtl' : 'ltr';
  element.textContent = result.explanation;
}

// Shared words can flag mixed prose but cannot establish English on their own.
const sharedWords = /^(a|an|can|in|on|of|for|to|no|not|it)$/i;
const englishWords = new Set([
  'the', 'is', 'are', 'has', 'have', 'was', 'were', 'with', 'and', 'this', 'that',
  'there', 'because', 'does', 'did', 'cannot', 'without', 'enough', 'available',
  'insufficient', 'uncertain', 'unknown', 'evidence', 'possess', 'possesses',
]);
const englishInflections = /^(lack|contain|include|support|contradict|suggest|indicate|orbit|record|source|moon|day|show|confirm|remain)s?$/i;
const isEnglishCue = word => englishWords.has(word.toLowerCase()) || englishInflections.test(word);
const wordsIn = text => text.match(/\p{L}+/gu) ?? [];

// A conservative script and vocabulary check, not a semantic verifier.
// Count script-bearing words separately from inline references and URLs.
export function explanationLanguage(text) {
  const prose = text.replace(/https?:\/\/\S+|\[\d+\]/gu, ' ');
  const words = wordsIn(prose);
  const count = pattern => words.filter(word => pattern.test(word)).length;
  const he = count(/\p{Script=Hebrew}/u);
  const ru = count(/\p{Script=Cyrillic}/u);
  const latin = count(/\p{Script=Latin}/u);
  if (he >= 2 && ru >= 2) return;
  if (words.length > he + ru + latin) return;
  if (he >= 2 || ru >= 2) {
    if (prose.split(/[.!?;\n]/).some(part => wordsIn(part).some(word =>
        isEnglishCue(word) || sharedWords.test(word)) &&
        (part.match(/\b[a-z]+\b/g) ?? []).length >= 3)) return;
    if (he >= 2 && he >= latin) return 'he';
    if (ru >= 2 && ru >= latin && !/[іїєґў]/i.test(prose)) return 'ru';
    return;
  }
  if (latin >= 2 && words.some(isEnglishCue)) return 'en';
}

// Only explicit source-language metadata counts. A title or URL is insufficient.
export function sourceDisclosure(preference, codes) {
  const other = codes.some(code => isLanguage(code) && code !== preference);
  const incomplete = !codes.length || codes.some(code => !isLanguage(code));
  if (other) return incomplete ? 'other-unverified' : 'other';
  return incomplete ? 'unverified' : 'matched';
}

export function sourceNotice(result, requested, reused = false, requestedResponse) {
  const { sourceLanguage, sourceDisclosure: disclosure } = result;
  const parts = [];
  if (sourceLanguage) {
    parts.push(t('preferredNotice', {name: t(sourceLanguage)}));
    if (disclosure === 'other' || disclosure === 'other-unverified') parts.push(t('otherSources'));
    if (disclosure === 'unverified' || disclosure === 'other-unverified') parts.push(t('unverified'));
  } else if (reused) {
    parts.push(t('unknownSources'));
  }
  // languageNotice already directs users to Recheck for a response mismatch.
  const responseMismatch = requestedResponse && requestedResponse !== (result.responseLanguage ?? 'en');
  if (reused && requested !== sourceLanguage && !responseMismatch) {
    parts.push(t('freshHint'));
  }
  return parts.join(' ');
}
