# Lyrics-timing spike: data sources

- `han-jyutping.json`: Cantonese reading per Chinese character (most common reading, tone numbers
  removed, initials respelled j→y, z→j, c→ch). Generated from `jyut6ping3.chars.dict.yaml` of
  [rime-cantonese](https://github.com/rime/rime-cantonese), licensed CC BY 4.0.
- `han-pinyin.json`: Mandarin reading per Chinese character (first `kMandarin` reading, tones
  removed, respelled for the aligner: zh→j, x→sh, q→ch, c→ts, ü→yu/u), and `han-japanese.json`:
  Japanese readings per kanji (first `kJapaneseOn` reading | the `kJapaneseKun` readings).
  Generated from `Unihan_Readings.txt` of the [Unicode Character Database](https://www.unicode.org/)
  (Unihan, Unicode 18.0), © Unicode, Inc., used under the
  [Unicode License](https://www.unicode.org/terms_of_use.html).
- The aligner model, `onnx-community/mms-300m-1130-forced-aligner-ONNX` (from Meta's MMS), is
  downloaded at run time from Hugging Face and is not stored here.
