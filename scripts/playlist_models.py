"""Compute C and F for one playlist. Only accept local job records on stdin."""
import hashlib
import json
import subprocess
import sys
import tempfile
import time
from pathlib import Path

import numpy as np

HERE = Path(__file__).resolve().parent
ROOT = HERE.parent
sys.path[:0] = [str(HERE/'embeddings'), str(HERE/'structure')]
from rank import TAGS, analyze
from library import digest, work_id

C = ROOT/'private/structure-c'
F = ROOT/'private/phrase-f'
CACHE = ROOT/'private/acdf'


def send(part, **data):
    print(json.dumps(dict(part=part, **data), allow_nan=False, separators=(',', ':')), flush=True)


def atomic(path, write):
    with tempfile.NamedTemporaryFile(dir=path.parent, delete=False) as tmp:
        name = Path(tmp.name)
        try:
            write(tmp)
            tmp.close()
            name.replace(path)
        finally:
            tmp.close()
            name.unlink(missing_ok=True)


class Models:
    """Load neural networks only when a recording is absent from the cache."""
    separator = states = encoder = None

    def device(self):
        import torch
        torch.set_num_threads(4)
        return 'cuda' if torch.cuda.is_available() else 'cpu'

    def demucs(self):
        if self.separator is None:
            from features import load_separator
            self.separator = load_separator(self.device())
        return self.separator

    def structure(self, key, path):
        features = C/(key+'.features-v1.npz')
        sections = C/(key+'.sections-v1.json')
        vocal = None
        if not features.exists():
            from features import measure
            start = time.monotonic()
            values = measure(self.demucs(), path, self.device(), keep_vocal=True)
            vocal = values.pop('vocal')
            atomic(features, lambda f: np.savez(f, **values, elapsed=time.monotonic()-start))
        if not sections.exists():
            import infer
            if self.states is None:
                self.states = infer.load_states(self.device())
            start = time.monotonic()
            with np.load(features) as values:
                seconds = float(values['duration'])
                bounds, labels = infer.predict(self.states, values['spec'], self.device())
            result = dict(model='All-In-One Harmonix', revision=infer.REVISION,
                          sections=infer.sections(bounds, labels, seconds), duration=seconds,
                          elapsed=time.monotonic()-start)
            atomic(sections, lambda f: f.write(json.dumps(result).encode()))
        return analyze(C, key), vocal

    def embed(self, path, lines, parts, vocal):
        import extract
        if self.encoder is None:
            if not extract.MODEL_DIR.is_dir():
                raise FileNotFoundError('MERT')
            self.encoder = extract.Encoder(extract.MODEL_DIR, self.device())
        wave = extract.read_audio(path)
        if vocal is None and lines:
            from stems import vocal as separate
            vocal = separate(self.demucs(), path, self.device())
        def pool(audio, spans):
            return np.asarray([extract.pooled_interval(self.encoder, audio, a, b)
                               for a, b in spans], dtype='float32').reshape(-1, self.encoder.hidden)
        return dict(full_mix=extract.full_vector(self.encoder, wave),
                    phrases=pool(vocal, lines), sections=pool(wave, parts))


def existing():
    """Index CLI output by digest and exact interval, never by playlist position."""
    if not (F/'embeddings-v1.json').exists():
        return {}
    try:
        meta = json.loads((F/'embeddings-v1.json').read_text(encoding='utf8'))
        if (meta['version'], meta['layer'], meta['sample_rate']) != (1, 6, 24000):
            return {}
        with np.load(F/'embeddings-v1.npz') as data:
            result = {song['key']: dict(full_mix=data_row, phrases=[], sections=[])
                      for song, data_row in zip(meta['songs'], data['full_mix'], strict=True)}
            for field in ('phrases', 'sections'):
                for row, vec in zip(meta[field], data[field], strict=True):
                    result[row['key']][field].append(((row['start'], row['end']), vec))
        return result
    except (OSError, ValueError, KeyError):
        return {}


def vectors(models, prior, key, path, lines, parts, vocal):
    old = prior.get(key)
    if old and all([p for p, v in old[k]] == spans for k, spans in
                   [('phrases', lines), ('sections', parts)]):
        return dict(full_mix=old['full_mix'],
                    **{k: np.asarray([v for p, v in old[k]]) for k in ('phrases', 'sections')})
    signature = hashlib.sha256(json.dumps([key, lines, parts]).encode()).hexdigest()
    file = CACHE/('mert6-v1-'+signature+'.npz')
    if file.exists():
        with np.load(file) as data:
            return dict(data)
    result = models.embed(path, lines, parts, vocal)
    atomic(file, lambda f: np.savez_compressed(f, **result))
    return result


def summarize(rows):
    from report import f1_data
    from neighbors import personal_data
    meta = dict(songs=[], phrases=[], sections=[])
    arrays = dict(full_mix=[], phrases=[], sections=[])
    for i, (track, lines, parts, vec) in enumerate(rows):
        title = track['title']
        meta['songs'].append(dict(index=i, title=title, artist='', work=work_id(title),
                                  src='', duration=track['duration']))
        arrays['full_mix'].append(vec['full_mix'])
        for kind, spans in [('phrases', lines), ('sections', parts)]:
            for (a, b), v in zip(spans, vec[kind], strict=True):
                meta[kind].append(dict(song=i, title=title, src='', start=a, end=b))
                arrays[kind].append(v)
    arrays = {k: np.asarray(a) for k, a in arrays.items()}
    f1 = f1_data(meta, arrays, 43109)
    def clip(x):
        return dict(row=rows[x['song']][0]['index'], start=x['start'], end=x['end'])
    groups = [dict(count=g['count'], examples=[clip(f1['items'][i]) for i in g['examples']])
              for g in f1['groups']]
    views = personal_data(meta, arrays)
    for view in views.values():
        for p in view['points']:
            p['row'] = rows[p.pop('song')][0]['index']
    return dict(tracks=len(rows), groups=groups, views=views)


def failure(exc):
    print(type(exc).__name__, str(exc)[:180], file=sys.stderr, flush=True)
    if isinstance(exc, ModuleNotFoundError):
        return '缺少 Python 依赖 '+str(exc.name)
    if isinstance(exc, FileNotFoundError):
        return '请检查本机模型、FFmpeg 和音频文件是否齐全'
    return '部分录音或模型无法处理，请核对文件和依赖'


def run(tracks):
    C.mkdir(parents=True, exist_ok=True)
    CACHE.mkdir(parents=True, exist_ok=True)
    prior, models = existing(), Models()
    songs, embeddings = [], []
    errors = {'C': [], 'F': []}
    for n, track in enumerate(tracks, 1):
        key, path = track['key'], Path(track['path'])
        lines = [tuple(x) for x in track['lines']]
        parts, voice = [], None
        with tempfile.TemporaryDirectory(dir=CACHE) as tmp:
            try:
                if digest(path) != key:
                    raise ValueError('Audio changed')
                if path.suffix.lower() in ('.m4a', '.aac', '.opus', '.webm', '.mp4'):
                    wav = Path(tmp)/'audio.wav'
                    subprocess.run(['ffmpeg', '-nostdin', '-v', 'error', '-i', str(path),
                                    '-t', '601', '-ac', '2', str(wav)], check=True, timeout=120)
                    path = wav
            except Exception as exc:
                for part in errors:
                    errors[part].append(failure(exc))
                continue
            send('C', progress=f'分析乐段 {n} / {len(tracks)}')
            try:
                song, voice = models.structure(key, path)
                parts = [(s['start'], s['end']) for s in song['sections']]
                segments = [dict(start=s['start'], end=s['end'], label=TAGS.get(s['label'], '未定'),
                                 reasons=s['reasons'], reject=s['reject']) for s in song['sections']]
                songs.append(dict(row=track['index'], sections=segments, picks=song['orders']['independent']))
            except Exception as exc:
                errors['C'].append(failure(exc))
            send('F', progress=f'提取音乐向量 {n} / {len(tracks)}')
            try:
                vec = vectors(models, prior, key, path, lines, parts, voice)
                embeddings.append((track, lines, parts, vec))
            except Exception as exc:
                errors['F'].append(failure(exc))
    def warning(part):
        issues = errors[part]
        return f'{len(issues)} 首未完成。{issues[0]}' if issues else ''
    send('C', result=dict(songs=songs), warning=warning('C'))
    send('F', progress='聚类乐句并比较歌单中的所有作品')
    try:
        send('F', result=summarize(embeddings) if embeddings else None, warning=warning('F'))
    except Exception as exc:
        send('F', error=failure(exc))


if __name__ == '__main__':
    run(json.load(sys.stdin))
