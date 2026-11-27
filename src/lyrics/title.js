// Turns a YouTube video title into an artist / track guess and a lyrics search query.

const TAGS = [
  'Official Music Video', 'Official Lyric Video', 'Official Video', 'Official M/V', 'Official MV', 'M/V',
  'Official Audio', 'Music Video', 'Lyric Video', 'Lyrics', 'Official', 'MV', 'HD', '4K',
  '官方版', '官方', '高清', '完整版',
];
const TAG_RE = new RegExp(`(?<![A-Za-z])(?:${TAGS.join('|')})(?![A-Za-z])`, 'gi');
const SEPARATORS = [' - ', ' – ', ' — ', ' | ', ' _ ']; // "_": Korean MV titles ("IU _ Palette")
const FEAT_RE = /\s+(?:ft\.?|feat\.?|featuring)\s.*$/i;
// Brackets that TW/HK/CN uploaders use around the song name.
const SONG_BRACKET_RE = /《([^》]*)》|「([^」]*)」|『([^』]*)』|【([^】]*)】/g;
const EDGE_PUNCT_RE = /^[\s\-–—|:：/~]+|[\s\-–—|:：/~]+$/g;

function tidy(s) {
  return s.replace(TAG_RE, ' ').replace(/\s+/g, ' ').replace(EDGE_PUNCT_RE, '').trim();
}

// Korean MV titles put the song in single quotes after the artist: "BTS 'Dynamite' Official MV"
// (an apostrophe inside a word, as in "Girls' Generation", doesn't open one)
const QUOTED_RE = /(?:^|\s)['‘’"“]([^'‘’"“”]+)['‘’"”](?![\p{L}\p{N}])/u;

function stripBrackets(s) {
  // "(G)I-DLE": a bracket glued to the word after it is part of a name, not a note
  return s.replace(/\([^)]*\)(?![\p{L}\p{N}])|\[[^\]]*\]|（[^）]*）|【[^】]*】|《[^》]*》|「[^」]*」|『[^』]*』/gu, ' ');
}

function dropFeat(s) {
  return s.replace(FEAT_RE, '').trim();
}

function result(artist, track) {
  artist = artist ? dropFeat(artist) : null;
  track = dropFeat(track);
  return { artist: artist || null, track, query: artist ? `${artist} ${track}`.trim() : track };
}

/**
 * @param {string} title
 * @returns {{ artist: string|null, track: string, query: string }}
 */
export function cleanTitle(title) {
  // 1. A bracketed song name: the first 《》「」『』【】 group that isn't just tags like 【MV】.
  for (const m of title.matchAll(SONG_BRACKET_RE)) {
    const inner = tidy(m[1] ?? m[2] ?? m[3] ?? m[4] ?? '');
    if (!inner) continue;
    const before = tidy(stripBrackets(title.slice(0, m.index)));
    const after = tidy(stripBrackets(title.slice(m.index + m[0].length)));
    return result(before || after || null, inner);
  }

  // 2. "Artist - Track" with an ordinary separator.
  const rest = tidy(stripBrackets(title));
  const unquote = (s) => s.replace(/^['‘’"“](.*)['‘’"”]$/u, '$1').trim();
  let cut = -1;
  let sepLen = 0;
  for (const sep of SEPARATORS) {
    const i = rest.indexOf(sep);
    if (i > 0 && (cut === -1 || i < cut)) { cut = i; sepLen = sep.length; }
  }
  if (cut > 0) {
    const after = tidy(rest.slice(cut + sepLen).split('|')[0]);
    const q = after.match(QUOTED_RE);
    return result(tidy(rest.slice(0, cut)), q ? tidy(q[1]) : unquote(after));
  }
  // 3. "Artist 'Track'" (Korean MV titles)
  const q = rest.match(QUOTED_RE);
  if (q && q.index > 0) return result(tidy(rest.slice(0, q.index)), tidy(q[1]));
  return result(null, tidy(rest.split('|')[0]));
}

/**
 * Another name the title gives in brackets right after `name`: Korean MV titles write both
 * ("아이유(IU) _ 밤편지(Through the Night)"), and LRCLIB may list the song under either.
 * Not a featured artist or tags ("(Feat. G-DRAGON)", "(Official MV)").
 * @returns {string|null}
 */
export function bracketAlt(title, name) {
  if (!name) return null;
  const i = title.toLowerCase().indexOf(name.toLowerCase());
  if (i < 0) return null;
  const m = title.slice(i + name.length).match(/^\s*[(（]([^)）]+)[)）]/);
  if (!m || /^\s*(?:ft\.?|feat\.?|featuring)\s/i.test(m[1])) return null;
  const alt = tidy(m[1]);
  return alt && alt.toLowerCase() !== name.toLowerCase() ? alt : null;
}
