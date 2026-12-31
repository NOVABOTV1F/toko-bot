const safeCode = value => /^[A-Z0-9_]{1,48}$/.test(String(value || '')) ? String(value) : '';
const DIAGNOSTIC_MARKER = Symbol.for('toko-bot.telegramFetchDiagnostics');

export function withTelegramFetchDiagnostics(fetchImpl = globalThis.fetch, logger = console) {
  // Jangan bungkus dua kali: load-env.js sudah memasang diagnostics global.
  if (fetchImpl?.[DIAGNOSTIC_MARKER] && fetchImpl?.__telegramLogger === logger) return fetchImpl;
  const diagnosedFetch = async function diagnosedFetch(input, init) {
    let telegramApi = false;
    try {
      const url = new URL(typeof input === 'string' || input instanceof URL ? input : input?.url);
      telegramApi = url.protocol === 'https:' && url.hostname === 'api.telegram.org';
    } catch {}
    try {
      return await fetchImpl(input, init);
    } catch (error) {
      if (telegramApi) {
        const cause = error?.cause;
        const code = safeCode(cause?.code);
        const syscall = safeCode(String(cause?.syscall || '').toUpperCase());
        logger.error?.(`[telegram-network] API fetch failed${code ? `: ${code}` : ''}${syscall ? ` (${syscall})` : ''}`);
      }
      throw error;
    }
  };
  diagnosedFetch[DIAGNOSTIC_MARKER] = true;
  diagnosedFetch.__telegramLogger = logger;
  return diagnosedFetch;
}
