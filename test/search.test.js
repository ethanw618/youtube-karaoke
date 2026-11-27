import { test } from 'node:test';
import assert from 'node:assert/strict';
import { artistNames, searchQueries, searchLoose, autoQueries } from '../src/lyrics/search.js';

test('an artist credit in two scripts, or joined by x / &, gives each name', () => {
  assert.deepEqual(artistNames('陳奕迅 Eason Chan'), ['陳奕迅', 'Eason Chan']);
  assert.deepEqual(artistNames('A x B'), ['A', 'B']);
  assert.deepEqual(artistNames('Simon & Garfunkel'), ['Simon', 'Garfunkel']);
  assert.deepEqual(artistNames('Eason Chan'), ['Eason Chan']);
});

test('a pasted video title is also searched without tags, by each artist name, and as the song alone', () => {
  assert.deepEqual(searchQueries('陳奕迅 Eason Chan《Shall We Talk》[Official MV]'), [
    '陳奕迅 Eason Chan《Shall We Talk》[Official MV]',
    '陳奕迅 Eason Chan Shall We Talk',
    '陳奕迅 Shall We Talk',
    'Eason Chan Shall We Talk',
    'Shall We Talk',
  ]);
  assert.deepEqual(searchQueries('Shall We Talk'), ['Shall We Talk']);
});

test('looser queries fill in when the typed one finds nothing; results merged without repeats', async () => {
  const db = {
    '陳奕迅 Eason Chan Shall We Talk': [{ id: 1, syncedLyrics: 'x' }, { id: 2, syncedLyrics: null }],
    '陳奕迅 Shall We Talk': [{ id: 1, syncedLyrics: 'x' }, { id: 3, syncedLyrics: 'x' }],
  };
  const asked = [];
  const out = await searchLoose('陳奕迅 Eason Chan《Shall We Talk》[Official MV]', async (q) => { asked.push(q); return db[q] || []; });
  assert.deepEqual(out.map((r) => r.id), [1, 3]);
  assert.equal(asked.length, 5);
  // stops once enough are found
  const few = [];
  await searchLoose('陳奕迅 Eason Chan《Shall We Talk》', async (q) => { few.push(q); return [{ id: q.length, syncedLyrics: 'x' }]; }, { limit: 1 });
  assert.equal(few.length, 1);
});

test('automatic lookup also tries the names a Korean MV title gives in brackets', () => {
  assert.deepEqual(autoQueries('[MV] 아이유(IU) _ 밤편지(Through the Night)'),
    ['아이유 밤편지', '아이유 Through the Night', 'IU 밤편지', 'IU Through the Night', '밤편지', 'Through the Night']);
  assert.deepEqual(autoQueries('[MV] 태연 (TAEYEON) - 사계 (Four Seasons)').slice(0, 4),
    ['태연 사계', '태연 Four Seasons', 'TAEYEON 사계', 'TAEYEON Four Seasons']);
  // a featured artist or a note in brackets is not another name
  assert.deepEqual(autoQueries('[MV] IU(아이유) _ Palette(팔레트) (Feat. G-DRAGON)'),
    ['IU Palette', 'IU 팔레트', '아이유 Palette', '아이유 팔레트', 'Palette', '팔레트']);
  assert.deepEqual(autoQueries("NewJeans (뉴진스) 'Ditto' Official MV (side A)").slice(0, 2), ['NewJeans Ditto', '뉴진스 Ditto']);
  assert.deepEqual(autoQueries('Eason Chan - 富士山下 (Official MV) [HD]'), ['Eason Chan 富士山下', '富士山下']);
});
