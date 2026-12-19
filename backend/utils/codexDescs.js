// Product-description translation through the Codex CLI (ChatGPT plan, no API
// cost), in batches bounded by characters -- same setup as codexNames.js.
// Identical source texts are sent once (brands reuse one description for many
// products); the caller maps the result back by text.
const { execFile } = require('child_process');
const { promisify } = require('util');
const fs = require('fs');
const os = require('os');
const path = require('path');
const execFileAsync = promisify(execFile);

const hasPersian = t => /[؀-ۿ]/.test(t || '');
const MAX_CHARS = 5000;
const MAX_ITEMS = 12;

const PROMPT = `You translate product descriptions for an online fashion/lifestyle/cosmetics shop. Input is a JSON array of {id, text}; each text is Turkish or English.
Return ONLY a JSON object mapping each id (as a string) to {"fa": "...", "en": "..."}.
Rules:
- fa: natural, fluent Persian as used in Iranian online shops, not word-for-word. Keep the meaning, the order of information and any line breaks (\\n). Do not add claims that are not in the original.
- en: natural English. If the text is already English keep it (fix obvious typos only).
- Never translate or transliterate brand names or product line names; keep them in Latin letters.
- Keep sizes, numbers, percentages and model codes exactly (30 ml, %100 cotton -> 100% cotton / ۱۰۰٪ پنبه).
- No extra commentary, no markdown fences.`;

async function callCodex(items) {
  const prompt = `${PROMPT}\n\nInput:\n${JSON.stringify(items)}`;
  const outFile = path.join(os.tmpdir(), `descs-${process.pid}-${Date.now()}.txt`);
  try {
    const run = execFileAsync(process.env.CODEX_BIN || 'codex', [
      'exec', '--skip-git-repo-check', '--ephemeral', '--ignore-user-config', '--ignore-rules',
      '-s', 'read-only', '-C', os.tmpdir(), '--output-last-message', outFile, prompt,
    ], { timeout: 10 * 60 * 1000, maxBuffer: 20 * 1024 * 1024 });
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

// texts: array of distinct source strings (one batch, <= MAX_CHARS total).
// Returns Map(text -> { fa, en }) of the ones that passed validation.
async function translateDescBatch(texts) {
  const out = await callCodex(texts.map((text, id) => ({ id, text })));
  const result = new Map();
  texts.forEach((text, id) => {
    const r = out[String(id)];
    const fa = typeof r?.fa === 'string' ? r.fa.trim() : '';
    const en = typeof r?.en === 'string' ? r.en.trim() : '';
    if (!hasPersian(fa) || fa.length < text.length * 0.3 || fa.length > text.length * 3 + 50) return;
    result.set(text, { fa, en });
  });
  return result;
}

// Splits distinct texts into batches by the character / item budget.
function batchTexts(texts) {
  const batches = [];
  let cur = [], len = 0;
  for (const t of texts) {
    if (cur.length && (len + t.length > MAX_CHARS || cur.length >= MAX_ITEMS)) { batches.push(cur); cur = []; len = 0; }
    cur.push(t); len += t.length;
  }
  if (cur.length) batches.push(cur);
  return batches;
}

module.exports = { translateDescBatch, batchTexts, hasPersian };
