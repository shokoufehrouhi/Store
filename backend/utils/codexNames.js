// Product-name translation through the Codex CLI (signed in with the ChatGPT
// plan, no API cost) in batches -- the free machine translators in
// translate.js hit their daily quota / a dead Azure key (2026-12-17: 4,687
// live products had a Turkish or English name_fa), and Codex is both better
// on fashion vocabulary and far fewer calls when 25 names share one.
// Same CLI setup as heldTranslate.js (CODEX_BIN, `codex login` once).
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const execFileAsync = promisify(execFile);

const CODEX_TIMEOUT_MS = 6 * 60 * 1000;
const NAME_MAX = 120; // products.name_* are VarChar(120)
const hasPersian = t => /[؀-ۿ]/.test(t || '');

const PROMPT = `You translate product names for an online fashion/lifestyle/cosmetics shop. Input is a JSON array of {id, brand, name}; each name is Turkish or English.
Return ONLY a JSON object mapping each id (as a string) to {"fa": "...", "en": "..."}.
Rules:
- fa: natural, fluent Persian as used in Iranian online clothing/beauty shops, not word-for-word (e.g. پیراهن, شلوار جین, کفش اسپرت, بلوز, ست). Short like a product title.
- en: natural English product title. If the name is already English keep it as is (fix obvious typos only).
- Never translate or transliterate brand names or product line names (Mango, Defacto, Koton, Nike Air Max, MISSHA, Kiko...): keep them in Latin letters in both fa and en.
- Keep sizes, numbers and model codes exactly (30 ml, SPF 50, 501, 90's).
- Max 110 characters each. No extra commentary, no markdown fences.`;

async function callCodex(items) {
  const prompt = `${PROMPT}\n\nInput:\n${JSON.stringify(items)}`;
  const outFile = path.join(os.tmpdir(), `names-${process.pid}-${Date.now()}.txt`);
  try {
    // stdin must be closed or `codex exec` waits for EOF forever.
    const run = execFileAsync(process.env.CODEX_BIN || 'codex', [
      'exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '-s', 'read-only', '-C', os.tmpdir(), '--output-last-message', outFile, prompt,
    ], { timeout: CODEX_TIMEOUT_MS, maxBuffer: 20 * 1024 * 1024 });
    run.child.stdin.end();
    await run;
    const text = fs.readFileSync(outFile, 'utf8');
    return JSON.parse(text.slice(text.indexOf('{'), text.lastIndexOf('}') + 1));
  } catch (err) {
    throw new Error(`codex failed: ${(err.stderr || err.message || '').toString().slice(-300)}`);
  } finally {
    fs.rm(outFile, () => {});
  }
}

// products: [{ id, brand, name_tr }]. Returns Map(id -> { fa, en }) of the
// translations that passed validation (fa really Persian, unless the name is
// only a Latin brand/model, and within the column length). Throws if the
// Codex call itself fails (quota, not logged in...).
async function translateNamesWithCodex(products) {
  const out = await callCodex(products.map(p => ({ id: p.id, brand: p.brand || '', name: p.name_tr })));
  const result = new Map();
  for (const p of products) {
    const r = out[String(p.id)];
    const fa = typeof r?.fa === 'string' ? r.fa.trim() : '';
    const en = typeof r?.en === 'string' ? r.en.trim() : '';
    if (!fa || fa.length > NAME_MAX) continue;
    if (!hasPersian(fa) && fa.toLowerCase() !== p.name_tr.toLowerCase()) continue;
    result.set(p.id, { fa, en: en && en.length <= NAME_MAX ? en : '' });
  }
  return result;
}

module.exports = { translateNamesWithCodex, hasPersian };
