#!/usr/bin/env python3
"""程序化生成 BGM 与音效（占位配乐，后续可替换为版权曲目）。

输出：assets/audio/bgm.wav（39s 立体声）、whoosh.wav、pop.wav
"""

from __future__ import annotations

import wave
from pathlib import Path

import numpy as np

SR = 44100
BAR = 2.6
BEAT = BAR / 4
DUR = BAR * 15
OUT = Path(__file__).resolve().parent.parent / "assets" / "audio"

rng = np.random.default_rng(20261224)


def midi(n: int) -> float:
    return 440.0 * 2 ** ((n - 69) / 12)


CHORDS = {
    "F": [53, 57, 60],
    "C": [48, 52, 55],
    "Dm": [50, 53, 57],
    "Bb": [46, 50, 53],
}


def add(buf: np.ndarray, sig: np.ndarray, at: float, gain: float = 1.0, pan: float = 0.0) -> None:
    start = int(round(at * SR))
    end = min(len(buf), start + len(sig))
    if end <= start:
        return
    seg = sig[: end - start] * gain
    left = seg * (1 - max(0.0, pan))
    right = seg * (1 - max(0.0, -pan))
    buf[start:end, 0] += left
    buf[start:end, 1] += right


def kick() -> np.ndarray:
    t = np.arange(int(SR * 0.34)) / SR
    f = 46 + 95 * np.exp(-t * 30)
    body = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-t * 15)
    click = np.exp(-t * 500) * 0.35
    return (body + click) * 0.95


def clap() -> np.ndarray:
    n = int(SR * 0.22)
    t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = np.concatenate([[0], np.diff(noise)])
    env = np.zeros(n)
    for off in (0.0, 0.011, 0.023):
        s = int(off * SR)
        env[s:] = np.maximum(env[s:], np.exp(-(t[: n - s]) * 42))
    tail = np.exp(-t * 22) * 0.35
    return (noise * (env + tail)) * 0.5


def hat(open_: bool = False) -> np.ndarray:
    n = int(SR * (0.14 if open_ else 0.05))
    t = np.arange(n) / SR
    noise = rng.standard_normal(n)
    noise = np.diff(noise, prepend=0)
    noise = np.diff(noise, prepend=0)
    return noise * np.exp(-t * (26 if open_ else 95)) * 0.35


def rim() -> np.ndarray:
    n = int(SR * 0.07)
    t = np.arange(n) / SR
    tone = np.sin(2 * np.pi * 1250 * t) * np.exp(-t * 90)
    noise = rng.standard_normal(n) * np.exp(-t * 140) * 0.5
    return (tone + noise) * 0.35


def bass(freq: float, dur: float) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n) / SR
    sig = (
        np.sin(2 * np.pi * freq * t)
        + 0.28 * np.sin(2 * np.pi * 2 * freq * t)
        + 0.10 * np.sin(2 * np.pi * 3 * freq * t)
    )
    env = np.minimum(1.0, t / 0.008) * np.exp(-t * 2.2)
    rel = np.minimum(1.0, (dur - t) / 0.03)
    return sig * env * np.clip(rel, 0, 1) * 0.55


def pluck(freq: float, dur: float = 0.55, bright: float = 1.0) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n) / SR
    sig = np.zeros(n)
    for k in range(1, 6):
        sig += (bright ** (k - 1)) / k * np.sin(2 * np.pi * k * freq * t * (1 + 0.0008 * (k - 3)))
    env = np.minimum(1.0, t / 0.004) * np.exp(-t * 7.5)
    rel = np.minimum(1.0, (dur - t) / 0.05)
    return sig * env * np.clip(rel, 0, 1) * 0.28


def pad(freqs: list[int], dur: float) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n) / SR
    sig = np.zeros(n)
    for m in freqs:
        f = midi(m)
        sig += np.sin(2 * np.pi * f * t) + 0.3 * np.sin(2 * np.pi * 2 * f * t + 0.4)
    env = np.minimum(1.0, t / 0.35) * np.minimum(1.0, (dur - t) / 0.4)
    return sig * env * 0.055


def lead(freq: float, dur: float) -> np.ndarray:
    n = int(SR * dur)
    t = np.arange(n) / SR
    vib = 1 + 0.004 * np.sin(2 * np.pi * 5.2 * t)
    ph = 2 * np.pi * np.cumsum(freq * vib) / SR
    sig = np.sin(ph) + 0.22 * np.sin(3 * ph) + 0.08 * np.sin(5 * ph)
    env = np.minimum(1.0, t / 0.02) * np.exp(-t * 2.6) * np.clip((dur - t) / 0.06, 0, 1)
    return sig * env * 0.22


def main() -> None:
    OUT.mkdir(parents=True, exist_ok=True)
    n = int(SR * DUR)
    mix = np.zeros((n, 2))

    prog = ["F", "C", "Dm", "Bb", "F", "C", "Dm", "Bb", "F", "C", "Dm", "Bb", "F", "C", "F"]
    sections = {0: "intro", 1: "intro", 2: "groove", 3: "groove", 4: "break", 5: "break",
                6: "hook", 7: "hook", 8: "hook", 9: "hook2", 10: "hook2", 11: "hook2",
                12: "outro", 13: "outro", 14: "end"}
    kick_s, clap_s, hat_s, ohat_s, rim_s = kick(), clap(), hat(), hat(True), rim()

    motif = {  # 每小节 8 个八分音符的旋律（midi 或 None）
        "hook": [[72, None, 69, 72, 74, None, 72, 69], [69, None, 67, 69, 72, None, 69, 67],
                 [69, None, 72, 74, 77, None, 74, 72], [74, None, 72, 69, 67, None, 65, 67]],
        "hook2": [[72, 74, 72, 69, 65, None, 67, 69], [69, 67, 69, 72, None, 72, 74, 72],
                  [77, None, 74, 72, 69, None, 72, 69], [74, 72, 69, 67, None, None, 65, None]],
    }

    for b, chord in enumerate(prog):
        t0 = b * BAR
        sec = sections[b]
        root = midi(CHORDS[chord][0] - 12)
        tones = [midi(x + 12) for x in CHORDS[chord]]

        if sec != "break" and sec != "end":
            # drums
            for beat in range(4):
                if sec == "intro":
                    if beat == 0:
                        add(mix, kick_s, t0 + beat * BEAT, 0.55)
                    if beat in (1, 3):
                        add(mix, hat_s, t0 + beat * BEAT, 0.4, pan=-0.2)
                else:
                    if beat in (0, 2):
                        add(mix, kick_s, t0 + beat * BEAT, 0.82)
                    elif beat == 1 or beat == 3:
                        add(mix, clap_s, t0 + beat * BEAT, 0.55, pan=0.1)
                    add(mix, hat_s, t0 + beat * BEAT, 0.45, pan=-0.25)
                    add(mix, ohat_s, t0 + beat * BEAT + BEAT * 0.5, 0.5, pan=0.3)
            # bass
            if sec == "intro":
                for e in range(8):
                    if e in (0, 3, 4, 6):
                        add(mix, bass(root * (2 if e == 4 else 1), BEAT * 0.9), t0 + e * BEAT * 0.5, 0.65)
                for e, ch in enumerate([0, 1, 2, 1, 0, 2, 1, 2]):
                    add(mix, pluck(tones[ch] * 2, 0.5, 0.8), t0 + e * BEAT * 0.5, 0.5, pan=-0.15 + 0.1 * e)
            else:
                for e in range(8):
                    octave = 2 if e % 4 == 3 else 1
                    add(mix, bass(root * octave, BEAT * 0.46), t0 + e * BEAT * 0.5, 0.72)
                # 切分和弦
                for e in (1, 3, 5, 7):
                    for j, tm in enumerate(tones):
                        add(mix, pluck(tm, 0.34, 0.75), t0 + e * BEAT * 0.5, 0.42, pan=-0.25 + j * 0.2)
                # 琶音点缀
                for e in range(16):
                    if e % 2 == 0:
                        tm = tones[(e // 2) % 3] * 2
                        add(mix, pluck(tm, 0.28, 0.6), t0 + e * BEAT * 0.25, 0.22, pan=0.35 if e % 4 == 0 else -0.35)

            if sec in ("hook", "hook2"):
                line = motif[sec][(b - (6 if sec == "hook" else 9)) % 4]
                for e, note in enumerate(line):
                    if note is not None:
                        add(mix, lead(midi(note), BEAT * 0.9), t0 + e * BEAT * 0.5, 0.85, pan=0.12)

        elif sec == "break":
            add(mix, pad(CHORDS[chord], BAR * 1.02), t0, 1.6)
            add(mix, bass(root, BEAT * 1.7), t0, 0.5)
            add(mix, bass(root, BEAT * 1.7), t0 + BEAT * 2, 0.5)
            for e in range(8):
                add(mix, rim_s, t0 + e * BEAT * 0.5, 0.5 if e % 2 else 0.32, pan=0.2)
            if b == 5:
                # riser 进副歌
                rn = int(SR * BEAT * 2)
                tt = np.arange(rn) / SR
                noise = rng.standard_normal(rn)
                noise = np.concatenate([[0], np.diff(noise)])
                rise = (tt / (BEAT * 2)) ** 2.2 * 0.28
                add(mix, noise * rise, t0 + BEAT * 2, 0.8)

        else:  # end bar: 收束
            add(mix, kick_s, t0, 0.8)
            add(mix, clap_s, t0 + BEAT, 0.5)
            add(mix, bass(root, BEAT * 3.4), t0, 0.7)
            for j, tm in enumerate(tones):
                add(mix, pluck(tm, 1.4, 0.8), t0, 0.55, pan=-0.2 + 0.2 * j)
                add(mix, pluck(tm * 2, 1.2, 0.6), t0 + BEAT, 0.3, pan=0.2 - 0.2 * j)
            add(mix, pad(CHORDS[chord], BAR * 1.0), t0, 1.2)

    # 总线：轻微软削波 + 结尾淡出 + 峰值归一
    mix = np.tanh(mix * 1.1) / 1.1
    fade = int(SR * 1.4)
    mix[-fade:] *= np.linspace(1.0, 0.0, fade)[:, None] ** 1.5
    mix[: int(SR * 0.12)] *= np.linspace(0.0, 1.0, int(SR * 0.12))[:, None]
    mix = mix / np.max(np.abs(mix)) * 0.34
    write_wav(OUT / "bgm.wav", mix)

    # whoosh（峰值在约 62% 处）
    wn = int(SR * 0.62)
    t = np.arange(wn) / SR
    noise = rng.standard_normal(wn)
    kernel = np.ones(28) / 28
    low = np.convolve(noise, kernel, mode="same")
    high = np.concatenate([[0], np.diff(noise)])
    bright = np.clip(t / 0.62, 0, 1) ** 1.6
    env = np.exp(-((t - 0.62 * 0.62) / 0.17) ** 2)
    w = (low * (1 - bright) * 1.4 + high * bright * 0.8) * env
    w = w / np.max(np.abs(w)) * 0.42
    write_wav(OUT / "whoosh.wav", np.stack([w, w], axis=1))

    # pop（短促气泡音）
    pn = int(SR * 0.13)
    tp = np.arange(pn) / SR
    f = 190 + 380 * np.exp(-tp * 34)
    p = np.sin(2 * np.pi * np.cumsum(f) / SR) * np.exp(-tp * 32)
    p += rng.standard_normal(pn) * np.exp(-tp * 220) * 0.25
    p = p / np.max(np.abs(p)) * 0.42
    write_wav(OUT / "pop.wav", np.stack([p, p], axis=1))


def write_wav(path: Path, data: np.ndarray) -> None:
    clipped = np.clip(data, -1.0, 1.0)
    pcm = (clipped * 32767).astype("<i2")
    with wave.open(str(path), "wb") as wf:
        wf.setnchannels(pcm.shape[1] if pcm.ndim > 1 else 1)
        wf.setsampwidth(2)
        wf.setframerate(SR)
        wf.writeframes(pcm.tobytes())
    print(f"wrote {path} ({len(pcm) / SR:.2f}s, peak {np.max(np.abs(data)):.2f})")


if __name__ == "__main__":
    main()
