import english from './locales/en.js';
import { readLanguage, supported } from './interface-language.js';
export { readLanguage };

// Extension documents have separate module instances. Only Settings changes
// its own instance after initialization. Provider instructions never use it.
const loaders = {
  he: () => import('./locales/he.js'),
  ru: () => import('./locales/ru.js'),
};
const locales = { en: 'en-GB', he: 'he-IL', ru: 'ru-RU' };
let language = 'en';
let catalog = english;
let dates, numbers;
let generation = 0;

export async function useLanguage(code, page, load = async key => (await loaders[key]()).default) {
  const token = ++generation;
  let next;
  try {
    if (supported(code) && code !== 'en') next = await load(code);
  } catch { /* The English catalog is always bundled. */ }
  if (token !== generation) return;
  language = next ? code : 'en';
  catalog = next || english;
  dates = numbers = undefined;
  if (page?.documentElement) {
    page.documentElement.lang = language;
    page.documentElement.dir = language === 'he' ? 'rtl' : 'ltr';
    translatePage(page);
  }
}

export function formatNumber(value) {
  return (numbers ??= new Intl.NumberFormat(locales[language])).format(value);
}

export function formatDate(instant) {
  return (dates ??= new Intl.DateTimeFormat(locales[language], {
    dateStyle: 'medium', timeStyle: 'short',
  })).format(instant);
}

const slots = value => (value.match(/\{\w+\}/g) || []).sort().join();
export function validMessage(base, candidate) {
  return typeof candidate === 'string' && !!candidate.trim() &&
    !/[{}]/.test(candidate.replace(/\{\w+\}/g, '')) && slots(base) === slots(candidate);
}

export function message(key, values = {}) {
  const base = english[key];
  const translated = Object.hasOwn(catalog, key) && validMessage(base, catalog[key]);
  const lang = translated ? language : 'en';
  const text = (translated ? catalog[key] : base).replace(/\{(\w+)\}/g, (_, name) => {
    const value = String(values[name]);
    return lang === 'he' ? '\u2068' + value + '\u2069' : value;
  });
  return { text, lang };
}

export const t = (key, values) => message(key, values).text;

export function label(element, key, values, attribute) {
  const { text, lang } = message(key, values);
  if (attribute) element.setAttribute(attribute, text);
  else if (element.textContent !== text) element.textContent = text;
  element.lang = lang;
  element.dir = lang === 'he' ? 'rtl' : 'ltr';
}

function translatePage(root) {
  if (!root.querySelectorAll) return;
  for (const el of root.querySelectorAll('[data-i18n]')) label(el, el.dataset.i18n);
  for (const el of root.querySelectorAll('[data-aria]')) label(el, el.dataset.aria, {}, 'aria-label');
  for (const el of root.querySelectorAll('template')) translatePage(el.content);
}
