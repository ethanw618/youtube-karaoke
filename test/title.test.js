import { test } from 'node:test';
import assert from 'node:assert/strict';
import { cleanTitle } from '../src/lyrics/title.js';

test('artist - track with tags', () => {
  assert.deepEqual(cleanTitle('Eason Chan - 富士山下 (Official MV) [HD]'),
    { artist: 'Eason Chan', track: '富士山下', query: 'Eason Chan 富士山下' });
});

test('CJK brackets', () => {
  const r = cleanTitle('【MV】陳奕迅《富士山下》官方 4K');
  assert.equal(r.track, '富士山下');
  assert.equal(r.artist, '陳奕迅');
});

test('pipe and en dash separators', () => {
  assert.equal(cleanTitle('Adele – Hello | Official Music Video').track, 'Hello');
});

test('no separator still gives a query', () => {
  const r = cleanTitle('Someone Like You (Lyric Video)');
  assert.deepEqual(r, { artist: null, track: 'Someone Like You', query: 'Someone Like You' });
});

test('feat. removed from query', () => {
  assert.equal(cleanTitle('A - B ft. C (MV)').query, 'A B');
});

test('song name in 【】 after the artist', () => {
  assert.deepEqual(cleanTitle('【HD】周杰倫 Jay Chou【告白氣球】Official MV'),
    { artist: '周杰倫 Jay Chou', track: '告白氣球', query: '周杰倫 Jay Chou 告白氣球' });
});

test('song name in 【】 followed by an unspaced separator', () => {
  const r = cleanTitle('Jay Chou 周杰倫【告白氣球 Love Confession】-Official Music Video');
  assert.equal(r.track, '告白氣球 Love Confession');
  assert.equal(r.artist, 'Jay Chou 周杰倫');
});

test('song name in 「」 after an unspaced separator', () => {
  const r = cleanTitle('陳奕迅 Eason Chan -「富士山下」MV');
  assert.deepEqual(r, { artist: '陳奕迅 Eason Chan', track: '富士山下', query: '陳奕迅 Eason Chan 富士山下' });
});

test('whole title inside 【】', () => {
  assert.equal(cleanTitle('【陳奕迅 富士山下】').query, '陳奕迅 富士山下');
});

test('title that is only tags gives an empty query', () => {
  assert.equal(cleanTitle('【MV】').query, '');
});

test('Korean MV titles: underscore separator, song in single quotes, M/V tags', () => {
  const t = (title) => { const r = cleanTitle(title); return [r.artist, r.track]; };
  assert.deepEqual(t('[MV] IU(아이유) _ Palette(팔레트) (Feat. G-DRAGON)'), ['IU', 'Palette']);
  assert.deepEqual(t('[MV] 아이유(IU) _ 밤편지(Through the Night)'), ['아이유', '밤편지']);
  assert.deepEqual(t("BTS (방탄소년단) 'Dynamite' Official MV"), ['BTS', 'Dynamite']);
  assert.deepEqual(t("NewJeans (뉴진스) 'Ditto' Official MV (side A)"), ['NewJeans', 'Ditto']);
  assert.deepEqual(t("Girls' Generation 소녀시대 'Gee' MV"), ["Girls' Generation 소녀시대", 'Gee']);
  assert.deepEqual(t("LE SSERAFIM (르세라핌) 'ANTIFRAGILE' OFFICIAL M/V"), ['LE SSERAFIM', 'ANTIFRAGILE']);
  assert.deepEqual(t("(G)I-DLE - 'TOMBOY' Official Music Video"), ['(G)I-DLE', 'TOMBOY']);
  assert.deepEqual(t('[MV] 10CM _ 봄이 좋냐?? (What the Spring??)'), ['10CM', '봄이 좋냐??']);
});
