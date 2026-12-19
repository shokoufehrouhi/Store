// Fills in name_fa/name_en/desc_fa/desc_en for ACTIVE products imported from a
// single-language site whose translation failed at import (MyMemory quota
// spent, or no translator reachable) and so still hold the Turkish fallback.
// Everything goes through the Codex CLI (ChatGPT plan) in batches -- the
// Azure Translator fallback was dropped (dead key, and weak on fashion
// vocabulary). Run by the scheduler after every import round; does nothing
// between 01:58 and 09:10, and a failed Codex call (usage limit, not logged
// in) just leaves the rest for the next run. Inactive products are on hold
// until asked for (backfillNamesCodex.js / backfillDescsCodex.js --inactive).
const prisma = require('../prisma/client');
const { translateNamesWithCodex, hasPersian } = require('./codexNames');
const { translateDescBatch, batchTexts } = require('./codexDescs');
const { inTranslationQuiet } = require('./quietHours');

// Capped per run so a big backlog never holds up the scheduler's tick for long.
const CODEX_NAMES_PER_RUN = 300;
const CODEX_BATCH = 25;
const CODEX_DESC_BATCHES_PER_RUN = 20;

async function translateNames(products, log) {
  const todo = products.filter(p => p.name_tr && !hasPersian(p.name_fa)).slice(0, CODEX_NAMES_PER_RUN);
  let done = 0;
  for (let i = 0; i < todo.length; i += CODEX_BATCH) {
    if (inTranslationQuiet()) { log('[codex names] quiet hours, stopping'); break; }
    const batch = todo.slice(i, i + CODEX_BATCH);
    let result;
    try { result = await translateNamesWithCodex(batch); }
    catch (err) { log(`[codex names] ${err.message}`); return { done, failed: true }; }
    for (const p of batch) {
      const r = result.get(p.id);
      if (!r) continue;
      const data = { name_fa: r.fa };
      if (r.en && (!p.name_en || p.name_en === p.name_tr) && r.en !== p.name_en) data.name_en = r.en;
      try {
        await prisma.products.update({ where: { id: p.id }, data: { ...data, is_dirty: true, updated_at: new Date() } });
        done++;
      } catch (err) { log(`[codex names db error] #${p.id} ${err.message}`); }
    }
  }
  return { done, failed: false };
}

async function translateDescs(products, log) {
  const groups = new Map(); // desc_tr text -> products sharing it
  for (const p of products) {
    const t = (p.desc_tr || '').trim();
    if (!t || hasPersian(p.desc_fa)) continue;
    if (!groups.has(t)) groups.set(t, []);
    groups.get(t).push(p);
  }
  const batches = batchTexts([...groups.keys()]).slice(0, CODEX_DESC_BATCHES_PER_RUN);
  let done = 0;
  for (const texts of batches) {
    if (inTranslationQuiet()) { log('[codex descs] quiet hours, stopping'); break; }
    let result;
    try { result = await translateDescBatch(texts); }
    catch (err) { log(`[codex descs] ${err.message}`); break; }
    for (const [text, r] of result) {
      for (const p of groups.get(text)) {
        const data = { desc_fa: r.fa };
        if (r.en && (!p.desc_en || p.desc_en.trim() === text) && r.en !== p.desc_en) data.desc_en = r.en;
        try {
          await prisma.products.update({ where: { id: p.id }, data: { ...data, is_dirty: true, updated_at: new Date() } });
          done++;
        } catch (err) { log(`[codex descs db error] #${p.id} ${err.message}`); }
      }
    }
  }
  return done;
}

async function backfillTranslations({ log = console.log } = {}) {
  const result = { candidates: 0, codexNames: 0, codexDescs: 0 };
  if (inTranslationQuiet()) return result;
  const all = await prisma.products.findMany({ where: { is_active: true, name_tr: { not: '' } } });
  const todo = all.filter(p =>
    !hasPersian(p.name_fa) || (p.desc_tr && p.desc_tr.trim() && !hasPersian(p.desc_fa))
  );
  result.candidates = todo.length;
  if (!todo.length) return result;
  const names = await translateNames(todo, log);
  result.codexNames = names.done;
  if (!names.failed) result.codexDescs = await translateDescs(todo, log);
  return result;
}

module.exports = { backfillTranslations };
