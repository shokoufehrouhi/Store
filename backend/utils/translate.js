// Machine translation at import time: MyMemory (free, no account needed, but
// a 5,000-10,000 word/day quota). Azure Translator was removed 2026-12 (dead
// key, 401); real translations come from Codex in translationBackfill.js. A self-hosted
// LibreTranslate fallback was tried first but dropped — its bundled Argos
// models were unreliable on clothing/fashion vocabulary (see project notes).
// Used to backfill name_fa/name_en (and desc_fa/desc_en) when a product is
// imported from a single-language site.
const MYMEMORY_CONTACT_EMAIL = 'shokoufehrouhi@gmail.com';

const sleep = (ms) => new Promise(resolve => setTimeout(resolve, ms));

// MyMemory returns HTTP 429 for two very different situations that look
// identical at the status-code level: a transient per-second burst limit
// (retrying after a short backoff fixes it) and the daily word quota being
// fully spent (retrying does nothing until it resets — the body says
// "NEXT AVAILABLE IN <n> HOURS..."). Only the first is worth retrying; the
// second is thrown right away (the Turkish text is kept for the Codex backfill).
class QuotaExhaustedError extends Error {}

async function translateMyMemory(text, sourceLang, targetLang, retries = 4) {
  const url = `https://api.mymemory.translated.net/get?q=${encodeURIComponent(text)}&langpair=${sourceLang}|${targetLang}&de=${encodeURIComponent(MYMEMORY_CONTACT_EMAIL)}`;
  for (let attempt = 0; ; attempt++) {
    const res = await fetch(url);
    if (res.status === 429) {
      const data = await res.json().catch(() => null);
      const detail = data?.responseDetails || data?.responseData?.translatedText || '';
      if (/USED ALL AVAILABLE FREE TRANSLATIONS/i.test(detail)) {
        throw new QuotaExhaustedError(detail);
      }
      if (attempt >= retries) throw new Error(`HTTP 429 (still rate-limited after ${retries} retries)`);
      await sleep(3000 * (attempt + 1));
      continue;
    }
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
    const data = await res.json();
    if (data.responseStatus !== 200) throw new Error(data.responseDetails || String(data.responseStatus));
    // Can come back null/empty despite responseStatus 200 -- returned as-is,
    // that null reached a Mavi import's name_fa.slice() (2026-09-30, "Lyocell
    // Çapraz Bağlamalı Kahverengi Bluz"). Throwing keeps the Turkish text for the Codex backfill.
    const translated = data.responseData?.translatedText;
    if (typeof translated !== 'string' || !translated.trim()) throw new Error('empty translation in response');
    return translated;
  }
}


// MyMemory only: the Azure fallback was dropped (dead key). When it fails the
// importer keeps the Turkish text and translationBackfill.js fills in the
// real translation through Codex after the import round.
async function translateText(text, sourceLang, targetLang) {
  if (!text?.trim()) return '';
  return translateMyMemory(text, sourceLang, targetLang);
}

module.exports = { translateText, sleep, QuotaExhaustedError };
