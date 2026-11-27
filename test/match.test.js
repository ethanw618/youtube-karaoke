import { test } from 'node:test';
import assert from 'node:assert/strict';
import { normalizeText, similarity, matchTranscript, languageHint } from '../src/lyrics/match.js';

const EN = ['The city lights are glowing on the river tonight', 'I keep on walking down the empty avenue',
  'Every window tells a story of its own', 'Hold my hand and sing this song with me',
  'We were dreaming of the summer by the sea', 'Turn the music up and let the rhythm play',
  'Nothing ever stays the same when you are gone', 'Tomorrow morning we will start again'];
const KO = ['오늘 밤 강 위로 도시의 불빛이 반짝여', '나는 텅 빈 거리를 계속 걸어가', '모든 창문에는 저마다의 이야기가 있어',
  '내 손을 잡고 이 노래를 함께 불러줘', '우리는 바닷가의 여름을 꿈꾸고 있었지', '음악을 크게 틀고 리듬에 몸을 맡겨',
  '네가 떠나면 아무것도 그대로 남지 않아', '내일 아침 우리는 다시 시작할 거야'];
const timed = (texts) => texts.map((text, i) => ({ start: 10 + i * 5, end: 14 + i * 5, text }));

test('normalizes punctuation, spaces and case (Hangul and Latin)', () => {
  assert.equal(normalizeText('Hello, World!  안녕 하세요.'), 'helloworld안녕하세요');
  assert.equal(similarity('abc', 'abc'), 1);
  assert.equal(similarity('abc', 'xyz'), 0);
});

test('matches the right English window', () => {
  const m = matchTranscript('We were dreaming of the summer by the sea. Turn the music up', timed(EN));
  assert.ok(m);
  assert.ok(m.from <= 4 && m.to >= 4, `${m.from}-${m.to}`);
  assert.equal(m.albumStart, timed(EN)[m.from].start);
});

test('garbled Korean still picks the right line (real whisper-small transcripts)', () => {
  assert.equal(matchTranscript('오늘 밤 감위로 고시', timed(KO))?.from, 0);
  const m = matchTranscript('우리는 바다까지 여름을 봄포도 있었지.', timed(KO));
  assert.ok(m && m.from <= 4 && m.to >= 4);
});

test("overlapping windows don't count as rivals", () => {
  const m = matchTranscript('I keep on walking down the empty avenue. Every window', timed(EN));
  assert.ok(m && m.from <= 1 && m.to >= 1);
});

test('matcher rejects text unrelated to the lyrics', () => {
  assert.equal(matchTranscript('Thank you for watching', timed(EN)), null);
  assert.equal(matchTranscript('Thank you for watching', timed(KO)), null);
  assert.equal(matchTranscript('음악', timed(KO)), null);
  assert.equal(matchTranscript('', timed(EN)), null);
});

test('repeated chorus picks the occurrence nearest the region', () => {
  const lines = timed(['verse one goes here slowly', 'sing it loud tonight we shine', 'second verse is different words',
    'sing it loud tonight we shine', 'outro fades away']);
  const t = 'sing it loud tonight we shine';
  assert.equal(matchTranscript(t, lines), null); // no hint: ambiguous, so no anchor
  // chorus 2 is at album 25–29 (mid 27); heard at video 47 with region d ≈ 20 → second occurrence
  assert.equal(matchTranscript(t, lines, { hintD: 20, videoMid: 47 }).from, 3);
});

test('empty lines are ignored', () => {
  const lines = timed(['', ...EN.slice(0, 3), '', '']);
  const m = matchTranscript('I keep on walking down the empty avenue', lines);
  assert.equal(m.from, 2);
  assert.equal(matchTranscript('anything at all here', timed(['', ''])), null);
});

test('languageHint', () => {
  assert.equal(languageHint(timed(KO)), 'korean');
  assert.equal(languageHint(timed(['Hey hey hey baby', '오늘 반짝반짝 별이 빛나'])), 'korean');
  assert.equal(languageHint(timed(['こんにちは世界'])), 'japanese');
  assert.equal(languageHint(timed(['富士山下的風景'])), 'chinese');
  assert.equal(languageHint(timed(EN)), 'english');
  // other Latin-script lyrics aren't transcribed as English (made-up lines)
  assert.equal(languageHint(timed(['Bailamos toda la noche en la ciudad', 'y el corazón no quiere parar'])), 'spanish');
  assert.equal(languageHint(timed(['Wir tanzen durch die Nacht'])), null);
});

test('two-line chorus repeated three times: every occurrence can be matched', () => {
  const lines = timed(['first verse words here', 'shine bright tonight with me', 'we are the stars above',
    'second verse other words', 'shine bright tonight with me', 'we are the stars above',
    'bridge goes somewhere new', 'shine bright tonight with me', 'we are the stars above', 'the end']);
  const t = 'shine bright tonight with me we are the stars above';
  for (const [from, mid] of [[1, 1], [4, 4], [7, 7]]) {
    const windowMid = (lines[from].start + lines[from + 1].end) / 2;
    const m = matchTranscript(t, lines, { hintD: 30, videoMid: windowMid + 30 });
    assert.ok(m && m.from === from && m.to === from + 1, `occurrence at ${from}: ${JSON.stringify(m)}`);
  }
});

test('whisper hallucinations never match, even against similar lyrics', () => {
  const lines = timed(['I will be there for you', 'Feel the music in the air', '정말 사랑합니다', 'another line entirely']);
  assert.equal(matchTranscript('Thank you for watching!', lines), null);
  assert.equal(matchTranscript('[Music]', lines), null);
  assert.equal(matchTranscript('♪ ♪ ♪', lines), null);
  assert.equal(matchTranscript('시청해주셔서 감사합니다', lines), null);
  assert.equal(matchTranscript('Please subscribe to my channel', lines), null);
  // a real line still matches
  assert.equal(matchTranscript('I will be there for you', lines)?.from, 0);
});

// Cantonese songs: lyrics usually in Traditional characters, Whisper often writes Simplified.
const cantoLines = [
  { start: 10, end: 14, text: '我在這城市裏等你回來' },
  { start: 14, end: 18, text: '說過的話你還記得嗎' },
  { start: 18, end: 22, text: '時間會帶走所有的愛' },
  { start: 22, end: 26, text: '風吹過窗前沒有聲音' },
];

test('Traditional and Simplified characters normalize the same', () => {
  assert.equal(normalizeText('說過的話，你還記得嗎？'), normalizeText('说过的话 你还记得吗'));
  assert.equal(normalizeText('時間會帶走所有的愛'), normalizeText('时间会带走所有的爱'));
  assert.equal(normalizeText('我在這城市裏'), normalizeText('我在这城市里'));
});

test('a Simplified transcript matches Traditional lyrics', () => {
  const m = matchTranscript('说过的话你还记得吗', cantoLines);
  assert.deepEqual([m?.from, m?.to], [1, 1]);
  const m2 = matchTranscript('时间会带走所有的爱 风吹过窗前', cantoLines);
  assert.deepEqual([m2?.from, m2?.to], [2, 3]);
});

test('a Traditional transcript still matches Simplified lyrics', () => {
  const simp = cantoLines.map((l) => ({ ...l, text: l.text.replace('說過的話你還記得嗎', '说过的话你还记得吗') }));
  const m = matchTranscript('說過的話你還記得嗎', simp);
  assert.deepEqual([m?.from, m?.to], [1, 1]);
});
