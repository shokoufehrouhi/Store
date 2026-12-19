// The server must stay idle for translation work (user's rules): not between
// 20:00 and 24:00 (the import window -- keep the Codex usage limit free for
// it) and not between 01:58 and 09:10 (night; the last Codex call finishes
// before 02:00). Local time.
function inTranslationQuiet(now = new Date()) {
  const m = now.getHours() * 60 + now.getMinutes();
  return (m >= 1200) || (m >= 118 && m < 550);
}
module.exports = { inTranslationQuiet };
