#!/bin/sh
# Makes spoken test words (English and Korean, original text) for the lyrics-timing spike:
# dev/asr-words/<lang>-<n>.wav, each word recorded on its own so true word starts are known,
# plus an "ad-lib" phrase that is not in the lyrics. Writes dev/asr-words/words.json.
set -e
cd "$(dirname "$0")"
mkdir -p asr-words
python3 - <<'PY'
import json, subprocess
sets = {
  "en": "Hold my hand and sing this song with me tonight".split(),
  "ko": "내 손을 잡고 이 노래를 함께 불러줘".split(),
}
adlib = {"en": "oh yeah baby", "ko": "오 예 베이비"}
voices = {"en": None, "ko": "Flo (Korean (South Korea))"}
out = []
def say(lang, text, name):
    aiff, wav = f"asr-words/{name}.aiff", f"asr-words/{name}.wav"
    subprocess.run(["say", "-o", aiff] + (["-v", voices[lang]] if voices[lang] else []) + [text], check=True)
    subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@44100", "-c", "1", aiff, wav], check=True)
    subprocess.run(["rm", aiff], check=True)
    return wav.split("/")[-1]
for lang, words in sets.items():
    for i, w in enumerate(words):
        out.append({"lang": lang, "i": i, "text": w, "file": say(lang, w, f"{lang}-{i}")})
    out.append({"lang": lang, "i": -1, "text": adlib[lang], "file": say(lang, adlib[lang], f"{lang}-adlib"), "adlib": True})
json.dump(out, open("asr-words/words.json", "w"), ensure_ascii=False, indent=1)
print("wrote", len(out), "clips")
PY
