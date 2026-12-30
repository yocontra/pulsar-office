#!/usr/bin/env python3
"""Numbers for WAV files of capture-audio.ts and render-scenes.ts (32-bit float stereo). Needs numpy and ffmpeg.
  python3 scripts/audio/analyze.py <dir|file.wav> [from_s to_s]
Per file: LUFS, crest factor, level per band in dBFS, and the bands in the quietest second (is the room dead between events?).
"""
import re, subprocess, sys
from pathlib import Path
import numpy as np

BANDS = [(20, 200), (200, 1700), (1700, 6000), (6000, 16000)]
db = lambda v: 10 * np.log10(max(float(v), 1e-14))

def load(path):
    raw = np.fromfile(path, dtype="<f4", offset=44)
    rate = int(np.fromfile(path, dtype="<u4", count=1, offset=24)[0])
    return raw[: len(raw) // 2 * 2].reshape(-1, 2), rate

def bands(x, rate):
    w = np.hanning(len(x))[:, None]
    p = (np.abs(np.fft.rfft(x * w, axis=0)) ** 2).mean(axis=1) * 2 / (len(x) ** 2 * 0.375)
    f = np.fft.rfftfreq(len(x), 1 / rate)
    return [db(p[(f >= a) & (f < b)].sum()) for a, b in BANDS]

def main():
    target = Path(sys.argv[1])
    files = sorted(target.glob("*.wav")) if target.is_dir() else [target]
    print(f"{'file':<16}{'LUFS':>7}{'crest':>7} | {'<200':>6}{'-1.7k':>7}{'-6k':>7}{'-16k':>7} | quietest second")
    for f in files:
        x, rate = load(f)
        if len(sys.argv) > 3: x = x[int(float(sys.argv[2]) * rate): int(float(sys.argv[3]) * rate)]
        e = subprocess.run(["ffmpeg", "-hide_banner", "-nostats", "-i", str(f), "-af", "ebur128=framelog=quiet", "-f", "null", "-"], capture_output=True, text=True).stderr
        lufs = re.findall(r"I:\s+(-?[\d.]+|-inf) LUFS", e)[-1]
        rms = db((x ** 2).mean()); crest = 20 * np.log10(np.abs(x).max() + 1e-9) - rms
        secs = [x[i: i + rate] for i in range(0, len(x) - rate + 1, rate // 4)]
        quiet = min(secs, key=lambda s: (s ** 2).mean())
        show = lambda v: "".join(f"{b:7.1f}" for b in v)
        print(f"{f.stem:<16}{lufs:>7}{crest:7.1f} |{show(bands(x, rate))} |{show(bands(quiet, rate))}")

if __name__ == "__main__":
    main()
