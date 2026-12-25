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

SECONDS = 59
RATE = 24000
# (start ms, line). Times match the scenes in intro.html.
LINES = [
    (400, "Want a fresh Claude chat, without starting over?"),
    (4200, "Say you're fixing a bug. Every time Claude replies, it re-reads the whole chat."),
    (9200, "Every fix, every wrong turn. So long chats use more and more."),
    (14000, "A new chat is lighter. But it remembers nothing."),
    (17200, "So you explain it all again."),
    (21100, "Handoff tells you when to stop."),
    (23300, "At one hundred thousand tokens: finish this step."),
    (26700, "At one thirty: start nothing new."),
    (29200, "At one fifty, new work is paused."),
    (32500, "Now, type one command."),
    (34600, "Claude writes a short note."),
    (36500, "First, what's done."),
    (38100, "Then, what didn't work."),
    (39800, "And last, what's next."),
    (42300, "Open a new chat, and say: continue."),
    (45000, "It knows the next step, and which fix already failed."),
    (49100, "Forgot? A backup is saved, and your next chat gets it."),
    (53500, "It's free, and installs with two commands."),
    (56200, "So your next chat starts where this one stopped."),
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
