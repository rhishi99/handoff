#!/usr/bin/env python3
"""Voice script and sound mix for the intro video. Dev-only.

Needs kokoro-onnx, soundfile, ffmpeg, the two Kokoro model files and a music track.
Usage: voice.py MODEL_DIR MUSIC OUT.m4a [MUSIC OUT.m4a ...]
Each spoken line is cached in MODEL_DIR/lines, so only changed lines are made again.
"""
import hashlib
import subprocess
import sys
from concurrent.futures import ProcessPoolExecutor, ThreadPoolExecutor
from pathlib import Path

import numpy as np
import soundfile as sf

SECONDS = 79
RATE = 24000
# (start ms, line). Times match the scenes in intro.html.
LINES = [
    (500, "Long AI chats get heavy. New ones forget everything."),
    (5000, "Every time your agent replies, it reads the whole chat again."),
    (9400, "So the longer you work, the more each reply has to read."),
    (14600, "Start a new chat, and you explain it all over again."),
    (20200, "Handoff takes care of that, automatically."),
    (23000, "There's no command to type."),
    (26200, "At one hundred thousand tokens, it tells your agent to finish the step."),
    (30900, "At one thirty, to start nothing new."),
    (33900, "At one fifty, it pauses new work, and your agent writes a note."),
    (38600, "What's done."),
    (40200, "What didn't work."),
    (41900, "And what's next."),
    (44400, "Open a new chat, and it's pointed straight to that note."),
    (48600, "So it won't repeat the fix that failed."),
    (52600, "Closed early? A backup was already saved."),
    (56800, "Handoff also spots unsaved git work, flags old notes, and finds commands that keep failing."),
    (64400, "The note works in Codex, Gemini, Antigravity, Cursor, Copilot, and OpenCode too."),
    (71500, "It's free, and installs with two commands."),
    (74500, "Then open a new chat, and keep going."),
]


def speak(models: str, lines: list) -> None:
    from kokoro_onnx import Kokoro
    voice = Kokoro(f"{models}/kokoro.onnx", f"{models}/voices.bin")
    for path, text in lines:
        samples, rate = voice.create(text, voice="af_heart", speed=1.0, lang="en-us")
        assert rate == RATE
        sf.write(path, samples, RATE)


def mix(music: str, voice: Path, out: str) -> None:
    stereo = "aformat=sample_rates=48000:channel_layouts=stereo"
    subprocess.run([
        "ffmpeg", "-v", "error", "-y", "-i", music, "-i", str(voice), "-filter_complex",
        f"[0:a]atrim=0:{SECONDS},loudnorm=I=-23:TP=-3,{stereo},afade=t=in:d=0.15,afade=t=out:st={SECONDS - 2.5}:d=2.5[m];"
        f"[1:a]loudnorm=I=-16:TP=-2,{stereo},asplit[v][k];"
        "[m][k]sidechaincompress=threshold=0.03:ratio=4:attack=30:release=500[d];"
        "[d][v]amix=inputs=2:normalize=0:duration=first,alimiter=limit=0.9[o]",
        "-map", "[o]", "-t", str(SECONDS), "-ar", "48000", "-c:a", "aac", "-b:a", "128k", out,
    ], check=True)


def main() -> int:
    models, pairs = sys.argv[1], sys.argv[2:]
    cache = Path(models) / "lines"
    cache.mkdir(exist_ok=True)
    files = [cache / f"{hashlib.sha256(text.encode()).hexdigest()[:16]}.wav" for _, text in LINES]
    todo = [(str(f), text) for f, (_, text) in zip(files, LINES) if not f.exists()]
    if todo:
        with ProcessPoolExecutor(2) as pool:
            list(pool.map(speak, [models] * 2, [todo[::2], todo[1::2]]))

    track = np.zeros(SECONDS * RATE, dtype=np.float32)
    late = False
    for i, (start, text) in enumerate(LINES):
        samples, _ = sf.read(files[i], dtype="float32")
        end = start + len(samples) * 1000 // RATE
        limit = LINES[i + 1][0] if i + 1 < len(LINES) else SECONDS * 1000
        late |= end > limit
        print(f"{start:6d}-{end:6d} ms{'  TOO LONG' if end > limit else ''}  {text}")
        if end <= limit:
            at = start * RATE // 1000
            track[at:at + len(samples)] += samples
    if late:
        return 1
    voice = cache / "voice.wav"
    sf.write(voice, track, RATE)
    with ThreadPoolExecutor(2) as pool:
        list(pool.map(lambda p: mix(p[0], voice, p[1]), zip(pairs[::2], pairs[1::2])))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
