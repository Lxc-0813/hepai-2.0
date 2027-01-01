"""Extract multi-granularity MERT embeddings for local song matching.

The extractor deliberately keeps source audio, stems and reports local.  A full
song is represented by a duration-weighted pool of short windows.  Sections and
phrases are pooled from their own windows so the report can map every vector
back to the original recording.
"""
import argparse
import json
import math
import os
import time
from pathlib import Path

import numpy as np
import soundfile as sf
import soxr
import torch
from transformers import AutoFeatureExtractor, AutoModel

from library import output_path, recordings, signature, source_args

SAMPLE_RATE = 24_000
LAYER = 6
WINDOW = 12 * SAMPLE_RATE
MODEL_DIR = Path(__file__).resolve().parents[2] / 'local/mert-95m'


def read_audio(path):
    wave, rate = sf.read(path, always_2d=True, dtype='float32')
    wave = wave.mean(axis=1)
    if rate != SAMPLE_RATE:
        wave = soxr.resample(wave, rate, SAMPLE_RATE)
    return np.asarray(wave, dtype='float32')


def conv_length(n):
    for kernel, stride in zip((10, 3, 3, 3, 3, 2, 2), (5, 2, 2, 2, 2, 2, 2)):
        n = (n - (kernel - 1) - 1) // stride + 1
    return max(1, n)


class Encoder:
    def __init__(self, model_dir, device, batch_size=6):
        self.device = torch.device(device)
        self.batch_size = batch_size
        self.extractor = AutoFeatureExtractor.from_pretrained(
            model_dir, local_files_only=True)
        self.model = AutoModel.from_pretrained(
            model_dir, local_files_only=True, trust_remote_code=True,
            output_hidden_states=True).eval().to(self.device)
        self.hidden = int(self.model.config.hidden_size)

    @torch.inference_mode()
    def encode(self, waves):
        if not waves:
            return np.empty((0, self.hidden), dtype='float32')
        result = []
        for start in range(0, len(waves), self.batch_size):
            batch = [np.asarray(w, dtype='float32') for w in waves[start:start+self.batch_size]]
            inputs = self.extractor(batch, sampling_rate=SAMPLE_RATE,
                                    padding=True, return_tensors='pt')
            values = inputs.input_values.to(self.device)
            mask = getattr(inputs, 'attention_mask', None)
            if mask is not None:
                mask = mask.to(self.device)
            outputs = self.model(values, attention_mask=mask,
                                 output_hidden_states=True)
            states = outputs.hidden_states[LAYER]
            for i, wave in enumerate(batch):
                n = min(states.shape[1], conv_length(len(wave)))
                result.append(states[i, :n].float().mean(dim=0).cpu().numpy())
            del values, mask, outputs, states
            if self.device.type == 'cuda':
                torch.cuda.empty_cache()
        return np.asarray(result, dtype='float32')


def windows(wave):
    if len(wave) == 0:
        return [np.zeros(SAMPLE_RATE, dtype='float32')]
    return [wave[start:min(len(wave), start + WINDOW)]
            for start in range(0, len(wave), WINDOW)]


def interval_wave(wave, start, end):
    a = max(0, int(round(start * SAMPLE_RATE)))
    b = min(len(wave), int(round(end * SAMPLE_RATE)))
    x = wave[a:b]
    # Very short clips are padded so the convolutional frontend has a stable
    # number of frames. The padding is removed from the reported time interval.
    return np.pad(x, (0, max(0, SAMPLE_RATE - len(x))))


def pooled_interval(encoder, wave, start, end):
    if end <= start:
        return np.zeros(encoder.hidden, dtype='float32')
    length = end - start
    if length <= WINDOW / SAMPLE_RATE:
        return encoder.encode([interval_wave(wave, start, end)])[0]
    clips = []
    cursor = start
    while cursor < end:
        clips.append(interval_wave(wave, cursor, min(end, cursor + WINDOW / SAMPLE_RATE)))
        cursor += WINDOW / SAMPLE_RATE
    return encoder.encode(clips).mean(axis=0)


def full_vector(encoder, wave):
    clips = windows(wave)
    vectors = encoder.encode(clips)
    weights = np.asarray([len(x) for x in clips], dtype='float32')
    return np.average(vectors, axis=0, weights=weights)


def relative_audio(path, out):
    return Path(os.path.relpath(path, out)).as_posix()


def save_json(path, value):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(value, ensure_ascii=False, separators=(',', ':')),
                    encoding='utf-8')


def main():
    ap = argparse.ArgumentParser()
    source_args(ap)
    ap.add_argument('--model', type=Path, default=MODEL_DIR)
    ap.add_argument('--stems', type=Path, default=None,
                    help='Directory containing 24 kHz vocal .npy files')
    ap.add_argument('--device', default='cuda')
    ap.add_argument('--batch-size', type=int, default=6)
    ap.add_argument('--granularity', choices=('full', 'all'), default='all',
                    help='Full-song vectors only, or full plus sections and phrases')
    args = ap.parse_args()
    out = output_path(args)
    out.mkdir(parents=True, exist_ok=True)
    cache = out / f'embedding-cache-v1-{args.granularity}'
    cache.mkdir(exist_ok=True)
    full_cache = out / 'embedding-cache-v1-full'
    stem_dir = (args.stems or out / 'staging-htdemucs-24k-v1').resolve()
    device = args.device if args.device != 'cuda' or torch.cuda.is_available() else 'cpu'
    songs = recordings(args)
    encoder = Encoder(args.model.resolve(), device, args.batch_size)
    song_meta, phrase_meta, section_meta = [], [], []
    full_mix, full_vocal, phrases, sections = [], [], [], []
    started = time.monotonic()
    for no, song in enumerate(songs, 1):
        key = song['key']
        cache_id = key if args.granularity == 'full' else f'{key}-{signature(song)}'
        cached = cache / f'{cache_id}.npz'
        prior_full = full_cache / f'{key}.npz'
        wave = read_audio(song['file'])
        vocal_path = stem_dir / f'{key}.npy'
        vocal = np.load(vocal_path, mmap_mode='r') if vocal_path.exists() else None
        if cached.exists():
            data = np.load(cached)
            mix_vec = data['full_mix']
            vocal_vec = data['full_vocal'] if 'full_vocal' in data else np.full_like(mix_vec, np.nan)
            phrase_vec = data['phrases']
            section_vec = data['sections']
        else:
            if args.granularity == 'all' and prior_full.exists():
                old = np.load(prior_full)
                mix_vec = old['full_mix']
                vocal_vec = old['full_vocal']
            else:
                mix_vec = full_vector(encoder, wave)
                vocal_vec = full_vector(encoder, vocal) if vocal is not None else np.full_like(mix_vec, np.nan)
            if args.granularity == 'all':
                phrase_vec = np.asarray([pooled_interval(encoder, vocal if vocal is not None else wave,
                                                          p['start'], p['end'])
                                         for p in song['lines']], dtype='float32')
                section_vec = np.asarray([pooled_interval(encoder, wave, p['start'], p['end'])
                                          for p in song['parts']], dtype='float32')
            else:
                phrase_vec = np.empty((0, encoder.hidden), dtype='float32')
                section_vec = np.empty((0, encoder.hidden), dtype='float32')
            tmp = cached.with_suffix('.tmp.npz')
            np.savez_compressed(tmp, full_mix=mix_vec, full_vocal=vocal_vec,
                                phrases=phrase_vec, sections=section_vec)
            tmp.replace(cached)
        song_index = len(song_meta)
        mix_index = len(full_mix)
        full_mix.append(mix_vec)
        full_vocal.append(vocal_vec)
        song_meta.append(dict(index=song_index, key=key, id=song['id'],
                              title=song['title'], artist=song['artist'], work=song['work'],
                              duration=song['duration'], src=relative_audio(song['file'], out),
                              mix_index=mix_index, has_vocal=bool(vocal is not None)))
        for j, (p, vec) in enumerate(zip(song['lines'], phrase_vec)):
            phrase_meta.append(dict(index=len(phrase_meta), song=song_index, key=key,
                                    title=song['title'], start=p['start'], end=p['end'],
                                    count=j+1, src=relative_audio(song['file'], out)))
            phrases.append(vec)
        for j, (p, vec) in enumerate(zip(song['parts'], section_vec)):
            section_meta.append(dict(index=len(section_meta), song=song_index, key=key,
                                     title=song['title'], label=p['label'], start=p['start'],
                                     end=p['end'], count=j+1, src=relative_audio(song['file'], out)))
            sections.append(vec)
        print(f'{no}/{len(songs)} {song["title"]} {time.monotonic()-started:.1f}s', flush=True)
    np.savez_compressed(out / 'embeddings-v1.npz',
                        full_mix=np.asarray(full_mix, dtype='float32'),
                        full_vocal=np.asarray(full_vocal, dtype='float32'),
                        phrases=np.asarray(phrases, dtype='float32'),
                        sections=np.asarray(sections, dtype='float32'))
    save_json(out / 'embeddings-v1.json', dict(version=1, model=str(args.model),
              layer=LAYER, sample_rate=SAMPLE_RATE, source_mode='vocal for phrases',
              songs=song_meta, phrases=phrase_meta, sections=section_meta))
    print(json.dumps(dict(songs=len(song_meta), phrases=len(phrase_meta),
                          sections=len(section_meta), output=str(out)), ensure_ascii=False))


if __name__ == '__main__':
    main()
