#!/usr/bin/env python3
"""Makes edenOS's interface sounds: app/src/main/res/raw/<pack>_<event>.wav.

Every sound is made here from plain tones and a little shaped noise, so nothing is borrowed. They are kept short,
soft at the start and quiet, so they sit under what is playing rather than over it.

Events: tap (a button), move (along a row, or the TV remote's arrows), toggle (a switch), open (into something),
back (out of something), play (a video starts) and done (a scrubbed movie is ready).

    python3 tools/make-sounds.py
"""
import os
import wave

import numpy as np
from scipy.signal import lfilter

RATE = 32000
OUT = os.path.join(os.path.dirname(__file__), '..', 'app', 'src', 'main', 'res', 'raw')
rng = np.random.default_rng(7)


def t(seconds):
    return np.arange(int(RATE * seconds)) / RATE


def env(n, attack, decay, hold=0.0):
    """Rises over attack seconds, holds, then dies away with the given time constant."""
    x = np.arange(n) / RATE
    a = np.clip(x / max(attack, 1e-4), 0, 1)
    a = np.sin(a * np.pi / 2) ** 2  # a soft, rounded start: no click
    d = np.where(x < attack + hold, 1.0, np.exp(-(x - attack - hold) / decay))
    return a * d


def tone(freq, seconds, attack, decay, partials=((1, 1.0),), hold=0.0, detune=0.0):
    x = t(seconds)
    out = np.zeros_like(x)
    for ratio, level in partials:
        f = freq * ratio
        out += level * (np.sin(2 * np.pi * f * x) + (np.sin(2 * np.pi * f * (1 + detune) * x) if detune else 0))
        # Higher partials die away faster, as in a struck wooden or glass bar.
    return out * env(len(x), attack, decay, hold)


def struck(freq, seconds, decay, partials, attack=0.003):
    """A struck bar: each partial with its own, faster decay the higher it is."""
    x = t(seconds)
    out = np.zeros_like(x)
    for ratio, level in partials:
        out += level * np.sin(2 * np.pi * freq * ratio * x) * env(len(x), attack, decay / (ratio ** 0.7))
    return out


def lowpass(x, cutoff):
    """A gentle one-pole low-pass, run twice, to round off any brightness."""
    a = np.exp(-2 * np.pi * cutoff / RATE)
    for _ in range(2):
        x = lfilter([1 - a], [1, -a], x)
    return x


def highpass(x, cutoff):
    return x - lowpass(x, cutoff)


def noise(seconds):
    return rng.standard_normal(int(RATE * seconds))


def room(x, size=0.22, mix=0.16):
    """A small, soft room, so sounds have a little air around them."""
    n = int(RATE * size)
    tail = noise(size) * np.exp(-np.arange(n) / (RATE * size / 5))
    tail = lowpass(tail, 3500)
    tail /= np.sqrt(np.sum(tail ** 2)) + 1e-9
    wet = np.convolve(x, tail)
    dry = np.concatenate([x, np.zeros(len(wet) - len(x))])
    return dry * (1 - mix) + wet * mix * 2.2


def place(parts, length):
    """Lays sounds out in time: parts is a list of (start in seconds, samples)."""
    out = np.zeros(int(RATE * length))
    for start, s in parts:
        i = int(start * RATE)
        j = min(len(out), i + len(s))
        out[i:j] += s[: j - i]
    return out


def finish(x, peak_db):
    """Trims silence, fades the very end, and sets the loudness."""
    x = x - np.mean(x)
    loud = np.where(np.abs(x) > np.max(np.abs(x)) * 0.002)[0]
    if len(loud):
        x = x[: loud[-1] + 1]
    fade = min(len(x), int(RATE * 0.02))
    x[-fade:] *= np.linspace(1, 0, fade) ** 2
    x = x / (np.max(np.abs(x)) + 1e-9) * (10 ** (peak_db / 20))
    return x


def save(pack, event, x):
    os.makedirs(OUT, exist_ok=True)
    path = os.path.join(OUT, f'{pack}_{event}.wav')
    data = (np.clip(x, -1, 1) * 32767).astype('<i2')
    with wave.open(path, 'wb') as w:
        w.setnchannels(1)
        w.setsampwidth(2)
        w.setframerate(RATE)
        w.writeframes(data.tobytes())
    return path, len(data) / RATE


# Notes, in hertz.
def note(name):
    names = {'C': -9, 'C#': -8, 'D': -7, 'D#': -6, 'E': -5, 'F': -4, 'F#': -3, 'G': -2, 'G#': -1, 'A': 0, 'A#': 1, 'B': 2}
    letters, octave = name[:-1], int(name[-1])
    return 440.0 * 2 ** ((names[letters] + 12 * (octave - 4)) / 12)


# ---- Eden: warm, wooden and round, like a small kalimba in a quiet room ----

WOOD = ((1, 1.0), (3.98, 0.18), (9.1, 0.04))


def eden():
    pluck = lambda n, length=0.5, decay=0.16: lowpass(struck(note(n), length, decay, WOOD), 5200)
    yield 'tap', finish(room(pluck('A5', 0.25, 0.07)), -20)
    yield 'move', finish(room(pluck('E6', 0.18, 0.045), mix=0.1), -27)
    yield 'toggle', finish(room(place([(0, pluck('E5', 0.3, 0.07)), (0.055, pluck('B5', 0.3, 0.08))], 0.4)), -21)
    yield 'open', finish(room(place([(0, pluck('A5', 0.5)), (0.05, pluck('C#6', 0.5)), (0.1, pluck('E6', 0.6, 0.2))], 0.8)), -18)
    yield 'back', finish(room(place([(0, pluck('E6', 0.4, 0.1)), (0.06, pluck('A5', 0.5, 0.14))], 0.6)), -21)
    chord = sum(lowpass(tone(note(n), 0.9, 0.035, 0.32, ((1, 1.0), (2, 0.12))), 4000) * lv
                for n, lv in (('A4', 1.0), ('E5', 0.7), ('A5', 0.5)))
    yield 'play', finish(room(chord, 0.3, 0.2), -18)
    yield 'done', finish(room(place([(i * 0.085, pluck(n, 0.9, 0.24 + i * 0.04)) for i, n in enumerate(['C6', 'E6', 'G6', 'C7'])], 1.3),
                               0.3, 0.2), -17)


# ---- Pebble: the quietest set, small rounded clicks and soft thuds ----

def click(freq, seconds=0.05, decay=0.012, body=0.6):
    n = noise(seconds) * env(int(RATE * seconds), 0.0008, decay * 0.5)
    n = lowpass(highpass(n, freq * 0.6), freq * 1.6)
    thud = tone(freq * 0.25, seconds, 0.001, decay, ((1, 1.0),))
    return n * (1 - body) + thud * body


def pebble():
    yield 'tap', finish(click(2400), -22)
    yield 'move', finish(click(3000, 0.035, 0.008, 0.4), -30)
    yield 'toggle', finish(place([(0, click(2000)), (0.045, click(2800))], 0.12), -23)
    blip = lambda f0, f1, seconds: lowpass(np.sin(2 * np.pi * np.cumsum(np.linspace(f0, f1, int(RATE * seconds))) / RATE)
                                           * env(int(RATE * seconds), 0.004, seconds / 4), 3000)
    yield 'open', finish(room(blip(420, 640, 0.12), 0.15, 0.1), -21)
    yield 'back', finish(room(blip(600, 400, 0.12), 0.15, 0.1), -22)
    yield 'play', finish(room(place([(0, blip(300, 450, 0.16)), (0.07, blip(450, 600, 0.18))], 0.3), 0.15, 0.12), -20)
    yield 'done', finish(room(place([(i * 0.09, blip(400 + i * 120, 520 + i * 140, 0.14)) for i in range(3)], 0.45), 0.2, 0.12), -19)


# ---- Breeze: airy and light, soft bells with a breath of air ----

BELL = ((1, 1.0), (2.76, 0.22), (5.4, 0.07), (8.9, 0.02))


def air(seconds, rising=True, centre=2400):
    x = noise(seconds)
    x = lowpass(highpass(x, centre * 0.5), centre * 1.6)
    shape = np.linspace(0, 1, len(x))
    shape = np.sin(shape * np.pi) ** 2 * (shape if rising else 1 - shape * 0.6)
    return x * shape


def breeze():
    bell = lambda n, length=0.6, decay=0.2: lowpass(struck(note(n), length, decay, BELL), 7000)
    yield 'tap', finish(room(bell('D6', 0.3, 0.06), 0.25, 0.2), -22)
    yield 'move', finish(room(bell('A6', 0.2, 0.035), 0.2, 0.14), -29)
    yield 'toggle', finish(room(place([(0, bell('D6', 0.3, 0.06)), (0.05, bell('A6', 0.35, 0.07))], 0.45), 0.25, 0.2), -22)
    yield 'open', finish(room(place([(0, air(0.22) * 0.25), (0.08, bell('F#6', 0.7, 0.22)), (0.13, bell('A6', 0.7, 0.22))], 0.9), 0.3, 0.24), -19)
    yield 'back', finish(room(place([(0, air(0.2, rising=False) * 0.22), (0.03, bell('A6', 0.5, 0.12)), (0.09, bell('D6', 0.6, 0.16))], 0.75),
                               0.3, 0.22), -21)
    pad = sum(lowpass(tone(note(n), 1.0, 0.08, 0.35, ((1, 1.0), (2, 0.08)), detune=0.002), 3800) * lv
              for n, lv in (('D5', 1.0), ('F#5', 0.6), ('A5', 0.6)))
    yield 'play', finish(room(pad, 0.35, 0.24), -19)
    yield 'done', finish(room(place([(0, air(0.3) * 0.2)] + [(0.06 + i * 0.1, bell(n, 1.0, 0.3)) for i, n in enumerate(['D6', 'F#6', 'A6', 'D7'])], 1.5),
                               0.35, 0.25), -18)


if __name__ == '__main__':
    for pack, sounds in (('eden', eden()), ('pebble', pebble()), ('breeze', breeze())):
        for event, x in sounds:
            path, seconds = save(pack, event, x)
            print(f'{os.path.relpath(path)}  {seconds * 1000:.0f} ms  {os.path.getsize(path) // 1024} KB')
