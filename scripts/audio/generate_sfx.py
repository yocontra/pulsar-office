#!/usr/bin/env python3
"""Generate studio-mastered 48 kHz physical-modeling weapon & combat SFX for Pulsar Office.

Outputs compact 160 kbps MP3 files into web/public/sfx/ using numpy + ffmpeg.
No harsh oscillators or flat noise bursts: every cue uses multi-layer transients,
inharmonic modal resonances, saturated air/blast bodies, and subtle office room tails.
"""
import math
import os
import subprocess
import sys
import tempfile
import wave

import numpy as np

SR = 48_000
ONLY = sys.argv[1:]  # name prefixes; no argument makes all files
ROOT = os.path.abspath(os.path.join(os.path.dirname(__file__), "..", ".."))
OUT_DIR = os.path.join(ROOT, "web", "public", "sfx")
os.makedirs(OUT_DIR, exist_ok=True)


def biquad_bandpass(x: np.ndarray, f0: float, q: float) -> np.ndarray:
    w0 = 2.0 * math.pi * f0 / SR
    alpha = math.sin(w0) / (2.0 * q)
    cw = math.cos(w0)
    b0, b1, b2 = alpha, 0.0, -alpha
    a0, a1, a2 = 1.0 + alpha, -2.0 * cw, 1.0 - alpha
    b0, b1, b2 = b0 / a0, b1 / a0, b2 / a0
    a1, a2 = a1 / a0, a2 / a0
    y = np.empty_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(x)):
        xi = float(x[i])
        yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        y[i] = yi
        x2, x1 = x1, xi
        y2, y1 = y1, yi
    return y


def biquad_lowpass(x: np.ndarray, f0: float, q: float = 0.707) -> np.ndarray:
    w0 = 2.0 * math.pi * f0 / SR
    alpha = math.sin(w0) / (2.0 * q)
    cw = math.cos(w0)
    b0, b1, b2 = (1 - cw) / 2, 1 - cw, (1 - cw) / 2
    a0, a1, a2 = 1 + alpha, -2 * cw, 1 - alpha
    b0, b1, b2 = b0 / a0, b1 / a0, b2 / a0
    a1, a2 = a1 / a0, a2 / a0
    y = np.empty_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(x)):
        xi = float(x[i])
        yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        y[i] = yi
        x2, x1 = x1, xi
        y2, y1 = y1, yi
    return y


def biquad_highpass(x: np.ndarray, f0: float, q: float = 0.707) -> np.ndarray:
    w0 = 2.0 * math.pi * f0 / SR
    alpha = math.sin(w0) / (2.0 * q)
    cw = math.cos(w0)
    b0, b1, b2 = (1 + cw) / 2, -(1 + cw), (1 + cw) / 2
    a0, a1, a2 = 1 + alpha, -2 * cw, 1 - alpha
    b0, b1, b2 = b0 / a0, b1 / a0, b2 / a0
    a1, a2 = a1 / a0, a2 / a0
    y = np.empty_like(x)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(x)):
        xi = float(x[i])
        yi = b0 * xi + b1 * x1 + b2 * x2 - a1 * y1 - a2 * y2
        y[i] = yi
        x2, x1 = x1, xi
        y2, y1 = y1, yi
    return y


def swept_bandpass(noise: np.ndarray, freqs: np.ndarray, q: float = 1.8) -> np.ndarray:
    y = np.empty_like(noise)
    x1 = x2 = y1 = y2 = 0.0
    for i in range(len(noise)):
        f0 = float(freqs[i])
        w0 = 2.0 * math.pi * max(40.0, min(14000.0, f0)) / SR
        alpha = math.sin(w0) / (2.0 * q)
        cw = math.cos(w0)
        a0 = 1.0 + alpha
        b0 = alpha / a0
        b2 = -alpha / a0
        a1 = -2.0 * cw / a0
        a2 = (1.0 - alpha) / a0
        xi = float(noise[i])
        yi = b0 * xi + b2 * x2 - a1 * y1 - a2 * y2
        y[i] = yi
        x2, x1 = x1, xi
        y2, y1 = y1, yi
    return y


def add_room_tail(x: np.ndarray, rt60: float = 0.28, mix: float = 0.22, seed: int = 1) -> np.ndarray:
    rng = np.random.default_rng(seed)
    ir_len = int(SR * rt60)
    t = np.arange(ir_len) / SR
    ir = rng.standard_normal(ir_len) * np.exp(-6.9 * t / rt60)
    # Carpeted office early reflections (wall slaps)
    for delay_ms, amp in [(9.0, 0.55), (16.5, 0.38), (27.0, 0.28), (41.0, 0.18)]:
        idx = int(SR * delay_ms / 1000.0)
        if idx < ir_len:
            ir[idx] += amp
    ir = biquad_lowpass(ir, 3400.0)
    ir /= max(1e-6, np.sqrt(np.sum(ir * ir)))
    wet = np.convolve(x, ir, mode="full")[: len(x) + ir_len // 2]
    dry = np.pad(x, (0, len(wet) - len(x)))
    return dry + wet * mix


def trim_and_normalize(x: np.ndarray, target_db: float = -1.2, fade_ms: float = 3.0) -> np.ndarray:
    if len(x) == 0:
        return x
    peak = float(np.max(np.abs(x)))
    if peak < 1e-6:
        return x
    # Soft-clip tiny stray spikes cleanly before normalizing
    x = np.tanh(x / max(1e-6, peak) * 1.15)
    peak = float(np.max(np.abs(x)))
    gain = (10.0 ** (target_db / 20.0)) / max(1e-6, peak)
    y = x * gain
    fade = min(int(SR * fade_ms / 1000.0), len(y) // 4)
    if fade > 1:
        y[:fade] *= 0.5 * (1.0 - np.cos(np.linspace(0, math.pi, fade)))
        y[-fade:] *= 0.5 * (1.0 + np.cos(np.linspace(0, math.pi, fade)))
    return np.clip(y, -0.99, 0.99)


def write_mp3(name: str, samples: np.ndarray, target_db: float = -1.2) -> None:
    if ONLY and not any(name.startswith(o) for o in ONLY):
        return
    y = trim_and_normalize(samples, target_db=target_db)
    pcm = (y * 32767.0).astype(np.int16)
    with tempfile.NamedTemporaryFile(suffix=".wav", delete=False) as tf:
        wav_path = tf.name
    try:
        with wave.open(wav_path, "wb") as wf:
            wf.setnchannels(1)
            wf.setsampwidth(2)
            wf.setframerate(SR)
            wf.writeframes(pcm.tobytes())
        out_path = os.path.join(OUT_DIR, f"{name}.mp3")
        subprocess.run(
            ["ffmpeg", "-y", "-loglevel", "error", "-i", wav_path, "-b:a", "160k", "-ar", str(SR), out_path],
            check=True,
        )
    finally:
        if os.path.exists(wav_path):
            os.unlink(wav_path)


def modal_wood(t: np.ndarray, modes, jitter: float = 1.0) -> np.ndarray:
    """Each listed mode is a group of close, unequal partials, as in a real irregular body. One sine per mode is heard as a note."""
    rng = np.random.default_rng(int(modes[0][0] * 7 + jitter * 1000))
    sig = np.zeros_like(t)
    for freq, amp, decay in modes:
        for _ in range(9):
            f = freq * jitter * 2.0 ** rng.uniform(-0.42, 0.42)
            sig += amp * rng.uniform(0.2, 0.62) * np.sin(2.0 * math.pi * f * t + rng.uniform(0, 6.28)) * np.exp(-t / (decay * rng.uniform(0.35, 1.0)))
    return sig * np.minimum(1.0, t / 0.0002)


def build_all() -> None:
    # --- 1. Bat Swings (Doppler turbulent air whip + subtle leather creak) ---
    for i in range(3):
        rng = np.random.default_rng(100 + i)
        dur = 0.27 + i * 0.02
        t = np.arange(int(SR * dur)) / SR
        p = t / dur
        env = np.sin(np.pi * np.power(p, 0.78)) ** 1.7
        noise = rng.standard_normal(len(t))
        f_hi = 260.0 + 980.0 * np.sin(np.pi * np.power(p, 0.65)) * (0.94 + i * 0.06)
        f_lo = 110.0 + 260.0 * np.sin(np.pi * np.power(p, 0.72))
        whip = swept_bandpass(noise, f_hi, q=2.1) * 0.72 + swept_bandpass(noise, f_lo, q=1.5) * 0.85
        # Subtle leather grip squeeze at start
        creak_t = np.clip((t - 0.01) / 0.04, 0, 1)
        creak = biquad_bandpass(rng.standard_normal(len(t)), 1450 + i * 90, 6.0) * np.exp(-((t - 0.025) / 0.012) ** 2) * 0.14
        write_mp3(f"bat-swing-{i}", add_room_tail(whip * env + creak, 0.18, 0.12, i), target_db=-2.2)

    # --- 2. Bat Hits (real walnut/ash modal crack + chest thump) ---
    for i in range(3):
        rng = np.random.default_rng(200 + i)
        dur = 0.34
        t = np.arange(int(SR * dur)) / SR
        j = 0.94 + i * 0.06
        wood = modal_wood(
            t,
            [(615, 0.82, 0.036), (1190, 0.62, 0.022), (2420, 0.38, 0.012), (3780, 0.22, 0.008)],
            jitter=j,
        )
        thump_f = 138.0 * np.exp(-t / 0.028) + 54.0
        thump = np.sin(2.0 * math.pi * np.cumsum(thump_f) / SR) * np.exp(-t / 0.075) * 1.15
        crack = biquad_highpass(rng.standard_normal(len(t)), 1600) * np.exp(-t / 0.0065) * 0.85
        mix = wood * 0.9 + thump + crack
        write_mp3(f"bat-hit-{i}", add_room_tail(mix, 0.30, 0.26, 200 + i), target_db=-0.8)

    # Heavy charged bat homerun hit
    rng = np.random.default_rng(299)
    t = np.arange(int(SR * 0.52)) / SR
    wood_h = modal_wood(t, [(520, 1.0, 0.055), (1080, 0.72, 0.034), (2180, 0.52, 0.018), (3420, 0.34, 0.012)])
    thump_h = np.sin(2.0 * math.pi * np.cumsum(165.0 * np.exp(-t / 0.035) + 46.0) / SR) * np.exp(-t / 0.12) * 1.45
    crack_h = biquad_highpass(rng.standard_normal(len(t)), 1200) * np.exp(-t / 0.009) * 1.05
    write_mp3("bat-heavy", add_room_tail(wood_h + thump_h + crack_h, 0.42, 0.32, 299), target_db=-0.5)

    # --- 3. Hand Saw Slash & Hit (granular serrated steel clicks + spring steel ring) ---
    for i in range(3):
        rng = np.random.default_rng(300 + i)
        dur = 0.28
        t = np.arange(int(SR * dur)) / SR
        p = t / dur
        noise = rng.standard_normal(len(t))
        swish = swept_bandpass(noise, 1800.0 + 1700.0 * np.sin(np.pi * p), q=2.6) * (np.sin(np.pi * p) ** 1.4) * 0.55
        # High-carbon steel blade flex whoosh
        ring = modal_wood(t, [(1780, 0.18, 0.09), (3320, 0.13, 0.055), (5420, 0.08, 0.03)], jitter=0.96 + i * 0.04)
        teeth = np.zeros_like(t)
        for k in range(18):
            pos = int(SR * (0.04 + k * 0.009 + rng.uniform(0, 0.002)))
            if pos + 200 < len(t):
                win = np.exp(-np.arange(200) / 28.0) * rng.standard_normal(200)
                teeth[pos : pos + 200] += win * (0.28 + 0.18 * math.sin(k / 18 * math.pi))
        teeth = biquad_bandpass(teeth, 4200, 1.4)
        write_mp3(f"saw-slash-{i}", add_room_tail(swish + ring + teeth * 0.9, 0.22, 0.18, 300 + i), target_db=-1.6)

    for i in range(2):
        rng = np.random.default_rng(350 + i)
        dur = 0.32
        t = np.arange(int(SR * dur)) / SR
        scrape = np.zeros_like(t)
        for k in range(28):
            pos = int(SR * (0.004 + k * 0.0072 + rng.uniform(0, 0.0018)))
            if pos + 260 < len(t):
                env_k = np.exp(-np.arange(260) / 36.0)
                scrape[pos : pos + 260] += env_k * rng.standard_normal(260)
        scrape = biquad_bandpass(scrape, 2900 + i * 350, 1.2) * 1.15
        steel = modal_wood(t, [(1920, 0.32, 0.10), (3680, 0.24, 0.06), (5910, 0.14, 0.03)], jitter=0.98 + i * 0.04)
        body = np.sin(2.0 * math.pi * np.cumsum(150.0 * np.exp(-t / 0.025) + 68.0) / SR) * np.exp(-t / 0.07) * 0.65
        write_mp3(f"saw-hit-{i}", add_room_tail(scrape + steel + body, 0.26, 0.22, 350 + i), target_db=-1.0)

    # --- 4. Sidearm Gunshot (supersonic crack + muzzle blast + bolt dual-click + indoor slapback) ---
    for i in range(3):
        rng = np.random.default_rng(400 + i)
        dur = 0.65
        t = np.arange(int(SR * dur)) / SR
        # Layer 1: Supersonic crack (< 1.5 ms)
        crack = biquad_highpass(rng.standard_normal(len(t)), 2400) * np.exp(-t / 0.0032) * 1.45
        # Layer 2: Explosive muzzle blast (dense low-mid punch)
        blast_noise = biquad_lowpass(rng.standard_normal(len(t)), 1450.0 + i * 110)
        blast_env = np.exp(-t / 0.042) * 1.35 + np.exp(-t / 0.11) * 0.35
        blast = np.tanh(blast_noise * blast_env * 2.1) * 1.15
        # Layer 3: Chest sub punch
        sub_f = (210.0 + i * 12) * np.exp(-t / 0.018) + 52.0
        sub = np.sin(2.0 * math.pi * np.cumsum(sub_f) / SR) * np.exp(-t / 0.075) * 1.25
        # Layer 4: Delayed metallic slide blowback cycle (chhk-clack at 18 ms & 64 ms)
        mech = np.zeros_like(t)
        for ms, f_m, amp in [(18.0, 2600.0, 0.34), (62.0, 1850.0, 0.26)]:
            idx = int(SR * ms / 1000.0)
            mt = np.arange(int(SR * 0.024)) / SR
            cl = biquad_bandpass(rng.standard_normal(len(mt)), f_m, 3.2) * np.exp(-mt / 0.0045) * amp
            mech[idx : idx + len(mt)] += cl
        mix = crack + blast + sub + mech
        write_mp3(f"gun-shot-{i}", add_room_tail(mix, 0.44, 0.34, 400 + i), target_db=-0.4)

    # --- 5. Brass Shell Casing Bounces (3 shrinking intervals) ---
    for i in range(2):
        rng = np.random.default_rng(450 + i)
        dur = 0.56
        t = np.arange(int(SR * dur)) / SR
        sig = np.zeros_like(t)
        bounces = [(0.0, 1.0), (0.19 + i * 0.02, 0.62), (0.31 + i * 0.015, 0.35), (0.39, 0.18)]
        for delay, amp in bounces:
            idx = int(SR * delay)
            bt = np.arange(len(t) - idx) / SR
            j = 0.96 + rng.uniform(0, 0.09)
            ping = modal_wood(bt, [(6200, 0.45, 0.028), (9450, 0.35, 0.020), (12900, 0.22, 0.014)], jitter=j)
            sig[idx:] += ping * amp
        write_mp3(f"gun-casing-{i}", add_room_tail(sig, 0.22, 0.16, 450 + i), target_db=-4.5)

    # --- 6. Dry fire click ---
    rng = np.random.default_rng(480)
    t = np.arange(int(SR * 0.09)) / SR
    df = biquad_bandpass(rng.standard_normal(len(t)), 3400, 4.0) * np.exp(-t / 0.004) * 1.1
    df += modal_wood(t, [(2100, 0.35, 0.007), (4600, 0.25, 0.004)])
    write_mp3("gun-dryfire", df, target_db=-2.8)

    # --- 7. Full Tactical Reload (1.18s: release -> slide out -> seat -> slide rack) ---
    rng = np.random.default_rng(490)
    dur = 1.20
    t = np.arange(int(SR * dur)) / SR
    rel = np.zeros_like(t)

    def place_burst(ms: float, seg: np.ndarray, gain: float = 1.0) -> None:
        idx = int(SR * ms / 1000.0)
        n = min(len(seg), len(rel) - idx)
        if n > 0:
            rel[idx : idx + n] += seg[:n] * gain

    # 50 ms: mag catch click
    ct = np.arange(int(SR * 0.028)) / SR
    place_burst(50, biquad_bandpass(rng.standard_normal(len(ct)), 3200, 4.0) * np.exp(-ct / 0.004), 0.7)
    # 160 ms: mag slide-out hollow scrape
    st = np.arange(int(SR * 0.14)) / SR
    place_burst(160, swept_bandpass(rng.standard_normal(len(st)), 1200 - 450 * st / 0.14, 2.2) * np.sin(np.pi * st / 0.14), 0.52)
    # 620 ms: firm mag insert + latch snap
    mt = np.arange(int(SR * 0.09)) / SR
    mag_in = np.sin(2.0 * math.pi * (170 * np.exp(-mt / 0.015) + 75) * mt) * np.exp(-mt / 0.028) * 0.9
    mag_in += biquad_bandpass(rng.standard_normal(len(mt)), 2400, 3.0) * np.exp(-mt / 0.007) * 0.65
    place_burst(620, mag_in, 1.0)
    # 900 ms: metallic two-stage slide rack (chhk - CHAK!)
    rt1 = np.arange(int(SR * 0.065)) / SR
    rack_back = biquad_bandpass(rng.standard_normal(len(rt1)), 2900, 2.8) * np.exp(-rt1 / 0.018) * 0.65
    rack_back += modal_wood(rt1, [(3800, 0.25, 0.014), (5600, 0.18, 0.009)])
    place_burst(895, rack_back, 0.95)
    rt2 = np.arange(int(SR * 0.085)) / SR
    rack_fwd = biquad_bandpass(rng.standard_normal(len(rt2)), 2100, 2.5) * np.exp(-rt2 / 0.012) * 0.95
    rack_fwd += modal_wood(rt2, [(1450, 0.45, 0.018), (3450, 0.35, 0.012), (6200, 0.22, 0.008)])
    place_burst(990, rack_fwd, 1.15)
    write_mp3("gun-reload", add_room_tail(rel, 0.20, 0.16, 490), target_db=-1.4)

    # --- 8. Weapon Equip Foley ---
    rng = np.random.default_rng(510)
    t = np.arange(int(SR * 0.22)) / SR
    write_mp3("equip-bat", modal_wood(t, [(580, 0.6, 0.02), (1120, 0.35, 0.012)]) + biquad_bandpass(rng.standard_normal(len(t)), 900, 2.0) * np.exp(-t / 0.04) * 0.28, target_db=-3.2)
    t = np.arange(int(SR * 0.24)) / SR
    write_mp3("equip-saw", modal_wood(t, [(2400, 0.45, 0.07), (4600, 0.3, 0.04)]) + biquad_bandpass(rng.standard_normal(len(t)), 3600, 3.0) * np.exp(-t / 0.03) * 0.32, target_db=-3.0)
    t = np.arange(int(SR * 0.24)) / SR
    eqg = np.zeros_like(t)
    eqg[: int(SR * 0.04)] += biquad_bandpass(rng.standard_normal(int(SR * 0.04)), 2400, 3.2) * np.exp(-np.arange(int(SR * 0.04)) / (SR * 0.008)) * 0.7
    idx = int(SR * 0.07)
    s2 = int(SR * 0.06)
    eqg[idx : idx + s2] += modal_wood(np.arange(s2) / SR, [(1800, 0.5, 0.015), (4100, 0.35, 0.010)])
    write_mp3("equip-gun", add_room_tail(eqg, 0.16, 0.14, 512), target_db=-2.6)

    # --- 9. Hit Confirm & Headshot Ding ---
    rng = np.random.default_rng(600)
    t = np.arange(int(SR * 0.06)) / SR
    hc = biquad_bandpass(rng.standard_normal(len(t)), 2800, 3.0) * np.exp(-t / 0.005) * 0.65 + np.sin(2.0 * math.pi * 880 * t) * np.exp(-t / 0.012) * 0.28
    write_mp3("hit-confirm", hc, target_db=-5.0)
    t = np.arange(int(SR * 0.22)) / SR
    hs = modal_wood(t, [(1975, 0.65, 0.055), (3951, 0.35, 0.032)]) + biquad_highpass(rng.standard_normal(len(t)), 3500) * np.exp(-t / 0.006) * 0.4
    write_mp3("headshot-ding", hs, target_db=-3.0)

    # --- 10. Body Carpet Fall Thuds & Chair Kick ---
    for i in range(2):
        rng = np.random.default_rng(700 + i)
        dur = 0.38
        t = np.arange(int(SR * dur)) / SR
        f_drop = (96.0 - i * 8) * np.exp(-t / 0.045) + 42.0
        thud = np.sin(2.0 * math.pi * np.cumsum(f_drop) / SR) * np.exp(-t / 0.095) * 1.3
        cloth = biquad_lowpass(rng.standard_normal(len(t)), 540.0) * np.exp(-t / 0.065) * 0.62
        write_mp3(f"body-thud-{i}", add_room_tail(thud + cloth, 0.24, 0.18, 700 + i), target_db=-1.6)

    rng = np.random.default_rng(750)
    dur = 0.44
    t = np.arange(int(SR * dur)) / SR
    ck = np.zeros_like(t)
    for ms, fq in [(0, 420), (45, 780), (110, 560), (195, 690)]:
        idx = int(SR * ms / 1000.0)
        kt = np.arange(int(SR * 0.06)) / SR
        ck[idx : idx + len(kt)] += biquad_bandpass(rng.standard_normal(len(kt)), fq, 3.0) * np.exp(-kt / 0.014) * (1.0 - ms / 300.0)
    write_mp3("chair-kick", add_room_tail(ck, 0.22, 0.20, 750), target_db=-2.2)

    total = sum(os.path.getsize(os.path.join(OUT_DIR, f)) for f in os.listdir(OUT_DIR) if f.endswith(".mp3"))
    count = len([f for f in os.listdir(OUT_DIR) if f.endswith(".mp3")])
    print(f"Generated {count} SFX files in {OUT_DIR} ({total / 1024:.1f} KB total)")


if __name__ == "__main__":
    build_all()
