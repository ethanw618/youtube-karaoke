#!/bin/sh
# Makes dev/test-voice.wav (mono, 44.1 kHz, ~20 s of speech) with macOS's built-in voice, for the AI spike page.
set -e
cd "$(dirname "$0")"
say -o test-voice.aiff "This is a test of the karaoke vocal remover. The voice sits in the middle of the mix, \
while the instruments play around it. If the separation works, you will hear only the music and none of these words. \
One, two, three, four. The quick brown fox jumps over the lazy dog, and the band keeps playing all night long."
afconvert -f WAVE -d LEI16@44100 -c 1 test-voice.aiff test-voice.wav
rm test-voice.aiff
echo "wrote dev/test-voice.wav"
