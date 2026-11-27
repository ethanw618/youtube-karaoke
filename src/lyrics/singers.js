// Who sings each line of a duet, from marks in the lyric file: "男：", "女：", "合：" (Hong Kong
// duets), or a singer's name from the artist credit ("Jace: …"). A mark holds until the next one.
// Singers: 'male', 'female', 'both', or 'voice1' / 'voice2' (named singers, in credit order).

const KIND = { 男: 'male', 女: 'female', 合: 'both', 合唱: 'both' };
const BOTH = /^(?:both|all|together|合|合唱|齊)$/i;
const BRACKET_MARK = /^\s*[（(【[]\s*(男|女|合唱|合)\s*[)）】\]]\s*/u;
const COLON_MARK = /^\s*(男|女|合唱|合)\s*[:：]\s*/u;
const NAME_MARK = /^\s*([^:：()（）]{1,24}?)\s*[:：]\s*/u;

/** The singers named in an artist credit ("Jace Chan & Terence Lam", "A x B", "A feat. B"). */
export function creditNames(artist) {
  return String(artist || '').split(/\s*(?:&|,|、|\/|\bx\b|×|\bfeat\.?|\bft\.?|\band\b|與|和)\s*/iu)
    .map((s) => s.trim()).filter(Boolean);
}

/** voice1 / voice2 / both for a name before a colon, or null if it isn't one of the singers. */
function namedVoice(name, names) {
  if (BOTH.test(name)) return 'both';
  const n = name.toLowerCase();
  const k = names.findIndex((full) => {
    const f = full.toLowerCase();
    return f === n || f.split(/\s+/).includes(n);
  });
  return k >= 0 && k < 2 ? `voice${k + 1}` : null;
}

/**
 * @param {Array<{ text: string }>} lines
 * @param {string} [artist] the track's artist credit
 * @returns the lines, marked ones as new objects with the mark taken out and `singer` set;
 *   unmarked lyrics come back as given
 */
export function singerMarks(lines, artist = '') {
  const names = creditNames(artist);
  let singer = null, any = false;
  const out = lines.map((l) => {
    const text = l.text || '';
    let m = text.match(BRACKET_MARK) || text.match(COLON_MARK), mark = m ? KIND[m[1]] : null;
    if (!m && names.length) {
      const n = text.match(NAME_MARK);
      const v = n ? namedVoice(n[1].trim(), names) : null;
      if (v) { m = n; mark = v; }
    }
    if (m) {
      singer = mark; any = true;
      const cut = m[0].length;
      const words = l.words?.map((w) => ({ ...w, from: Math.max(0, w.from - cut), to: Math.max(0, w.to - cut) })).filter((w) => w.to > w.from);
      return { ...l, text: text.slice(cut), singer, ...(l.words ? { words } : {}) };
    }
    return singer ? { ...l, singer } : l;
  });
  return any ? out : lines;
}
