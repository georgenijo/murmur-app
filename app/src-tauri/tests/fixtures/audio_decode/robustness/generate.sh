#!/bin/sh
# Regenerates the tiny synthetic seeds for the importer robustness harness
# (`src/audio_decode/robustness_tests.rs`). The speech is macOS `say` output
# of a fixed synthetic phrase; no recorded audio is involved.
set -eu

seed_dir=$(CDPATH= cd -- "$(dirname -- "$0")" && pwd)
ffmpeg_bin=${FFMPEG_BIN:-/opt/homebrew/bin/ffmpeg}
work=$(mktemp -d)
trap 'rm -rf "$work"' EXIT

say -o "$work/source.aiff" --data-format=BEI16@8000 "Seed."

# Short clips keep each mutated input fast to decode in debug builds.
"$ffmpeg_bin" -hide_banner -loglevel error -y -i "$work/source.aiff" -t 0.35 \
  -map_metadata -1 -fflags +bitexact -c:a pcm_s16be "$seed_dir/seed.aiff"
"$ffmpeg_bin" -hide_banner -loglevel error -y -i "$seed_dir/seed.aiff" \
  -map_metadata -1 -fflags +bitexact -c:a pcm_s16le "$seed_dir/seed.wav"
"$ffmpeg_bin" -hide_banner -loglevel error -y -i "$seed_dir/seed.aiff" \
  -map_metadata -1 -fflags +bitexact -c:a libmp3lame -b:a 32k -id3v2_version 0 -write_xing 0 \
  "$seed_dir/seed.mp3"
afconvert -f m4af -d aac -b 24000 "$seed_dir/seed.aiff" "$seed_dir/seed-aac.m4a"
afconvert -f m4af -d alac "$seed_dir/seed.aiff" "$seed_dir/seed-alac.m4a"
afconvert -f mp4f -d aac -b 24000 "$seed_dir/seed.aiff" "$seed_dir/seed-aac.mp4"
afconvert -f caff -d LEI16 "$seed_dir/seed.aiff" "$seed_dir/seed-pcm.caf"
afconvert -f caff -d alac "$seed_dir/seed.aiff" "$seed_dir/seed-alac.caf"
