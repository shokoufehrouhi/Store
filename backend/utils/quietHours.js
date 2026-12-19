// The server must stay idle at night (user's rule, 2026-12-18): no translation
// work between 01:58 and 09:10 local time, so the last Codex call finishes
// before 02:00.
function inTranslationQuiet(now = new Date()) {
  const m = now.getHours() * 60 + now.getMinutes();
  return m >= 118 && m < 550;
}
module.exports = { inTranslationQuiet };
