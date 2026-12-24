import { t } from './localization.js';
import { languageFailure } from './response-language.js';

const recovery = new Map([
  ['missing-profile', ['needProfile', 'settings']],
  ['missing-key', ['needKey', 'settings']],
  ['rejected-key', ['rejected', 'settings']],
  ['check-unavailable', ['noCheck']],
  ['linkup-usage-limit', ['linkLimit']],
  ['timeout', ['timeout']],
  ['usage-limit', ['exaLimit']],
  ['rate-limited', ['exaRate']],
  ['provider-failed', ['providerFailed']],
  ['unusable-reply', ['badReply']],
  ['automatic-fallback-failed', ['autoFailed']],
  ['fallback-unavailable', ['noAlternative', 'settings']],
]);

export function checkRecovery(code, defaultMessage, requestedLanguage = 'en') {
  if (code === 'language-unavailable') return [languageFailure(requestedLanguage)];
  if (code === 'provider-failed' && globalThis.navigator?.onLine === false) {
    return [t('offline')];
  }
  const entry = recovery.get(code);
  return entry ? [t(entry[0]), ...entry.slice(1)] : [defaultMessage];
}
