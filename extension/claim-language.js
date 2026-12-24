import { t, label } from './localization.js';
import { isLanguage } from './response-language.js';
import { collapseRepeatedAssertion } from './background/claim-draft.js';

export const unsupportedLanguage = 'unsupportedLang';
export const uncertainLanguage = 'uncertainLang';

// Use grammatical cues for short claims that Chrome cannot reliably classify.
// Never change the claim sent to assessment or assume that a script identifies a language.
const cues = {
  en: new Set('the is are was were has have had does did can will may not of in orbits means contains lacks opened'.split(' ')),
  he: new Set('יש אין לא היא הוא היה היו את על שני שתי של בשנת הודיעה נפתח נפתחה ייתכן לפי'.split(' ')),
  ru: new Set('у в на не есть два две это он она был была были сообщил сообщило открытие году возможно вокруг'.split(' ')),
};

export async function identifyClaim(text, detect = value => chrome.i18n.detectLanguage(value)) {
  const unquoted = text.trim().replace(/^(?:“([^”]+)”|"([^"]+)"|«([^»]+)»)[.!?]?$/u, '$1$2$3');
  const frame = unquoted.replace(/“[^”]*”|"[^"]*"|«[^»]*»|https?:\/\/\S+/gu, ' ').trim();
  const words = frame.toLowerCase().match(/\p{L}+/gu) ?? [];
  if (!words.length || (words.length === 1 && /^[A-Z]{2,}(?:\s+\d+)?[.!?]?$/u.test(frame))) return 'unclear';
  const signals = Object.keys(cues).filter(code => words.some(word => cues[code].has(word)));
  if (signals.length > 1) return 'uncertain';
  let reliable;
  try {
    const detection = await detect(frame);
    const primary = detection.languages?.[0];
    if (detection.isReliable && primary?.percentage >= 80) {
      reliable = primary.language?.split('-')[0].toLowerCase();
      if (reliable === 'iw') reliable = 'he';
      if (reliable === 'und') reliable = undefined;
    }
  } catch {
    // Local cues or explicit clarification still work without detection.
  }
  if (reliable && !isLanguage(reliable)) return 'unsupported';
  if (signals.length && reliable && signals[0] !== reliable) return 'uncertain';
  return reliable || signals[0] || 'uncertain';
}

export async function admissionIssue(claim, { claimLanguage, confirmed }) {
  const code = await identifyClaim(claim);
  if (code === 'unsupported') return 'unsupported-language';
  if (code === 'unclear') return 'unclear';
  if (code === 'uncertain' ? !confirmed : code !== claimLanguage) return 'language-uncertain';
}

export function setPassage(element, language) {
  element.lang = language ?? '';
  element.dir = language === 'he' ? 'rtl' : language ? 'ltr' : 'auto';
}

// The popup and fresh review use the same per-draft controls. Older views omit them.
export function mountClaimControls(get, field, status, invalidate, changed) {
  const source = get('source-language');
  if (!source) return;
  const restore = get('restore-claim');
  let original;
  const prompt = get('claim-confirmation');
  const choice = get('claim-language');
  const match = get('match-claim');
  let revision = 0;
  let detection;
  let text;
  let code;

  function render() {
    const selected = choice.value || (isLanguage(code) ? code : undefined);
    setPassage(field, selected);
    label(match, selected ? 'matchNamed' : 'match', selected ? { name: t(selected) } : {});
  }

  function update() {
    const current = ++revision;
    text = field.value;
    code = undefined;
    choice.value = '';
    prompt.hidden = true;
    render();
    detection = identifyClaim(collapseRepeatedAssertion(text.trim())).then(value => {
      if (revision !== current) return;
      code = value;
      render();
    });
  }

  function clarify() {
    prompt.hidden = false;
    label(status, uncertainLanguage);
  }

  restore.addEventListener('click', () => {
    if (original === undefined) return;
    field.value = original;
    original = undefined;
    restore.hidden = true;
    invalidate();
    update();
    changed?.('restore');
    field.focus?.();
    label(status, 'restored');
  });
  source.addEventListener('change', () => {
    invalidate();
    changed?.('choice');
  });
  choice.addEventListener('change', () => {
    invalidate();
    render();
    changed?.('choice');
    label(status, choice.value ? 'selected' : uncertainLanguage);
  });

  return {
    update, render,
    clarify,
    snapshot() {
      return { sourceChoice: source.value, ...(choice.value && { confirmedLanguage: choice.value }),
        ...(original !== undefined && { original }) };
    },
    hydrate(snapshot) {
      field.value = snapshot.text;
      original = snapshot.original;
      restore.hidden = original === undefined;
      source.value = snapshot.sourceChoice;
      update();
      if (snapshot.confirmedLanguage) {
        choice.value = snapshot.confirmedLanguage;
        prompt.hidden = false;
        render();
      }
    },
    forgetOriginal() {
      original = undefined;
      restore.hidden = true;
    },
    suggest(value) {
      original ??= field.value;
      field.value = value;
      restore.hidden = false;
      update();
    },
    reset() {
      original = undefined;
      restore.hidden = true;
      source.value = 'match';
      update();
    },
    pending(value) {
      restore.disabled = source.disabled = choice.disabled = value;
      if (!value && !prompt.hidden && !choice.value) choice.focus();
    },
    async resolve() {
      if (text !== field.value) update();
      const current = revision;
      await detection;
      if (revision !== current) return;
      if (code === 'unsupported' || code === 'unclear') {
        label(status, code === 'unsupported' ? unsupportedLanguage : 'clearClaim');
        return;
      }
      if (code === 'uncertain' && !choice.value) {
        clarify();
        return;
      }
      return { claimLanguage: choice.value || code, confirmed: !!choice.value, sourceChoice: source.value };
    },
  };
}
