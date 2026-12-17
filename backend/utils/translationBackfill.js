// Fills in name_fa/name_en/desc_fa/desc_en for products imported from a
// single-language site whose translation failed at import (name_fa/name_en
// left empty, or left as a Turkish-fallback stopgap equal to name_tr/
// desc_tr) — using translateText (MyMemory, falling back to Azure
// Translator, see translate.js). Run by the scheduler after every nightly
// import and by scripts/backfillTranslations.js by hand: a failure at
// import time (quota spent, or the server's network dropping for a moment
// — "fetch failed", 2026-10-08) used to stay untranslated until someone
// ran the script.
const prisma = require('../prisma/client');
const { translateText, sleep } = require('./translate');
const { translateNamesWithCodex, hasPersian } = require('./codexNames');

const needsTranslation = (val, fallback) => !val || val === fallback;

// Spaced out to stay under MyMemory's burst rate limit — 4 calls/product
// back-to-back with no gap gets HTTP 429'd almost every time.
//
// Many "Turkish" names are English already (MISSHA, Kiko…): tr->en gives
// the same text back, so the field still equals name_tr and keeps being
// picked up. Saving that would mark the product changed every night for
// nothing — it's left as is instead.
async function translateField(data, key, text, lang, log) {
  try {
    const translated = await translateText(text, 'tr', lang);
    if (translated.trim() !== text.trim()) data[key] = translated;
    translateField.failStreak = 0;
  } catch (err) {
    translateField.failStreak = (translateField.failStreak || 0) + 1;
    log(`  [field error] ${key}: ${err.message}`);
  }
  await sleep(1200);
}

// Names go through Codex first, 25 per call (see codexNames.js): the free
// translators were out of quota / had a dead Azure key for days. Capped per
// run so a big backlog never holds up the scheduler's tick for long; a failed
// Codex call (quota, not logged in) just leaves the rest for the next run.
const CODEX_NAMES_PER_RUN = 300;
const CODEX_BATCH = 25;
async function translateNamesFirst(products, log) {
  const todo = products.filter(p => p.name_tr && !hasPersian(p.name_fa)).slice(0, CODEX_NAMES_PER_RUN);
  let done = 0;
  for (let i = 0; i < todo.length; i += CODEX_BATCH) {
    const batch = todo.slice(i, i + CODEX_BATCH);
    let result;
    try { result = await translateNamesWithCodex(batch); }
    catch (err) { log(`[codex names] ${err.message}`); break; }
    for (const p of batch) {
      const r = result.get(p.id);
      if (!r) continue;
      const data = { name_fa: r.fa };
      if (r.en && (!p.name_en || p.name_en === p.name_tr) && r.en !== p.name_en) data.name_en = r.en;
      try {
        await prisma.products.update({ where: { id: p.id }, data: { ...data, is_dirty: true, updated_at: new Date() } });
        p.name_fa = data.name_fa; // so the per-field loop below doesn't call the free translators for it
        if (data.name_en) p.name_en = data.name_en;
        done++;
      } catch (err) { log(`[codex names db error] #${p.id} ${err.message}`); }
    }
  }
  return done;
}

async function backfillTranslations({ log = console.log } = {}) {
  const candidates = await prisma.products.findMany({
    where: { name_tr: { not: '' } },
  });
  // A product is picked up if ANY field still needs translation — the loop
  // below only calls the API for the specific field(s) that need it, so an
  // already-translated field is never re-called. Requiring EVERY field to
  // still be untranslated (tried previously) meant a product that partially
  // failed on one field would never be picked up again, leaving it stuck.
  const products = candidates.filter(p =>
    needsTranslation(p.name_fa, p.name_tr) ||
    needsTranslation(p.name_en, p.name_tr) ||
    (p.desc_tr && (needsTranslation(p.desc_fa, p.desc_tr) || needsTranslation(p.desc_en, p.desc_tr)))
  );
  const result = { candidates: products.length, updated: 0, unchanged: 0 };
  result.codexNames = await translateNamesFirst(products, log);

  // The free translators fail every call once their quota is spent or the
  // Azure key is dead -- thousands of 1.2s-spaced calls that can't succeed.
  // Stop after a few failures in a row; the next run tries again.
  translateField.failStreak = 0;
  for (const p of products) {
    if ((translateField.failStreak || 0) >= 5) { log('[backfill] 5 translation failures in a row, stopping until the next run'); break; }
    // Collected per-field (not one try/catch around all four) so one failed
    // field doesn't throw away translations that already succeeded for
    // this product — partial progress still gets saved.
    const data = {};
    if (needsTranslation(p.name_fa, p.name_tr)) await translateField(data, 'name_fa', p.name_tr, 'fa', log);
    if (needsTranslation(p.name_en, p.name_tr)) await translateField(data, 'name_en', p.name_tr, 'en', log);
    if (p.desc_tr && needsTranslation(p.desc_fa, p.desc_tr)) await translateField(data, 'desc_fa', p.desc_tr, 'fa', log);
    if (p.desc_tr && needsTranslation(p.desc_en, p.desc_tr)) await translateField(data, 'desc_en', p.desc_tr, 'en', log);

    if (Object.keys(data).length) {
      data.is_dirty = true;
      data.updated_at = new Date();
      try {
        await prisma.products.update({ where: { id: p.id }, data });
        result.updated++;
        log(`[ok] #${p.id} ${p.name_tr}`);
      } catch (err) {
        result.unchanged++;
        log(`[db error] #${p.id} ${p.name_tr} — ${err.message}`);
      }
    } else {
      result.unchanged++;
      log(`[skip] #${p.id} ${p.name_tr} — nothing new (already in that language, or failed)`);
    }
  }
  return result;
}

module.exports = { backfillTranslations };
