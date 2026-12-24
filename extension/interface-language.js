export const preference = 'interfaceLanguage';
export const supported = code => ['en', 'he', 'ru'].includes(code);

export async function readLanguage(local = globalThis.chrome?.storage?.local, timeout = 750) {
  let timer;
  try {
    const stored = await Promise.race([
      local.get(preference),
      new Promise(resolve => { timer = setTimeout(resolve, timeout); }),
    ]);
    return supported(stored?.[preference]) ? stored[preference] : 'en';
  } catch {
    return 'en';
  } finally {
    clearTimeout(timer);
  }
}
