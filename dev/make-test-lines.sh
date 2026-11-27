#!/bin/sh
# Makes spoken test "lyric lines" (English and Korean, original text) for the transcription spike:
# dev/asr-lines/<lang>-<n>.wav (mono, 16-bit, 44.1 kHz) and dev/asr-lines/lines.json.
set -e
cd "$(dirname "$0")"
mkdir -p asr-lines
python3 - <<'PY'
import json, subprocess
lines = {
  "en": ["The city lights are glowing on the river tonight", "I keep on walking down the empty avenue",
         "Every window tells a story of its own", "Hold my hand and sing this song with me",
         "We were dreaming of the summer by the sea", "Turn the music up and let the rhythm play",
         "Nothing ever stays the same when you are gone", "Tomorrow morning we will start again"],
  "ko": ["오늘 밤 강 위로 도시의 불빛이 반짝여", "나는 텅 빈 거리를 계속 걸어가",
         "모든 창문에는 저마다의 이야기가 있어", "내 손을 잡고 이 노래를 함께 불러줘",
         "우리는 바닷가의 여름을 꿈꾸고 있었지", "음악을 크게 틀고 리듬에 몸을 맡겨",
         "네가 떠나면 아무것도 그대로 남지 않아", "내일 아침 우리는 다시 시작할 거야"],
}
voices = {"en": None, "ko": "Flo (Korean (South Korea))"}
out = []
for lang, texts in lines.items():
    for i, text in enumerate(texts):
        aiff, wav = f"asr-lines/{lang}-{i}.aiff", f"asr-lines/{lang}-{i}.wav"
        cmd = ["say", "-o", aiff] + (["-v", voices[lang]] if voices[lang] else []) + [text]
        subprocess.run(cmd, check=True)
        subprocess.run(["afconvert", "-f", "WAVE", "-d", "LEI16@44100", "-c", "1", aiff, wav], check=True)
        subprocess.run(["rm", aiff], check=True)
        out.append({"lang": lang, "i": i, "text": text, "file": wav.split("/")[-1]})
json.dump(out, open("asr-lines/lines.json", "w"), ensure_ascii=False, indent=1)
print("wrote", len(out), "lines")
PY
