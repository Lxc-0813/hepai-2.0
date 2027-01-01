"""Join A and C by recording content, never by playlist position."""
import hashlib
import json
from pathlib import Path
import re
import unicodedata
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'private/phrase-f'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def work_id(title):
    text = unicodedata.normalize('NFKC', title).lower().strip()
    key = re.sub(r'\([^)]*\)|\[[^\]]*\]|【[^】]*】', '', text)
    key = re.sub(r'\s*[-–—·]\s*(?:live|cover|remix|remaster(?:ed)?|翻唱|伴奏|现场|原唱|重制|纯音乐|[0-9]{4}\s*ver).*$', '', key)
    return re.sub(r'\s+', '', key) or re.sub(r'\s+', '', text)


def local_recordings(audio, manifest=None):
    """Mirror the playlist ordering, version preference and title rules in local-recordings.mjs."""
    titles, order = {}, {}
    if manifest:
        for n, row in enumerate(read(manifest)['rows']):
            sid = str(row['id'])
            order.setdefault(sid, n)
            if row.get('title'):
                titles.setdefault(sid, (row['title'], row.get('artist') or ''))
    labels = audio.parent / 'titles.json'
    if labels.exists():
        for sid, label in read(labels).items():
            name, _, artist = label.partition(' · ')
            titles.setdefault(sid, (name, artist))
    seen, works = set(), set()
    for path in sorted(audio.iterdir(), key=lambda p: (order.get(p.stem, float('inf')), p.name)):
        if not path.is_file() or path.suffix.lower() not in {'.mp3', '.wav', '.flac', '.ogg'}:
            continue
        if path.stem in titles:
            title, artist = titles[path.stem]
        else:
            name = re.sub(r'^\d+ - (?=.+ - .+)', '', path.stem)
            artist, sep, title = name.partition(' - ')
            if not sep or work_id(name) == work_id(artist):
                title, artist = name, ''
        work = work_id(title)
        if work in works:
            continue
        key = digest(path)
        if key in seen:
            continue
        works.add(work)
        seen.add(key)
        yield path, key, title, artist


def library(source):
    a = read(source / 'private/phrase-a/boundaries.json')
    cfile = source / 'private/structure-c/analysis.json'
    c = read(cfile)
    phrases = {s['key']: s['rules'] for s in a['measurements']}
    result = []
    seen = set()
    for t in c['songs']:
        p = (cfile.parent / unquote(t['src'])).resolve()
        key = digest(p)
        work = work_id(t['title']) or key
        if work in seen or key in seen:
            continue
        if key not in phrases:
            raise ValueError(f"Missing phrase boundaries for {p.name}. Use the same playlist for A and C.")
        seen.update([work, key])
        lines = [dict(start=x['start'], end=x['end'], label='phrase')
                 for x in phrases[key] if not x['reject']]
        parts = [dict(start=x['start'], end=x['end'], label=x['label'])
                 for x in t['sections']]
        for seq in (lines, parts):
            if any(not 0 <= x['start'] < x['end'] <= t['duration']+.05 or
                   (j and x['start'] < seq[j-1]['end']-.001) for j, x in enumerate(seq)):
                raise ValueError(f"Invalid intervals: {p.name}")
        result.append(dict(key=key, id=p.stem, title=t['title'], artist=t['artist'],
                           duration=t['duration'], work=work, file=p,
                           parts=parts, lines=lines))
    return result


def signature(t):
    intervals = [t[k] for k in ('duration','parts','lines')]
    return hashlib.sha256(json.dumps(intervals, sort_keys=True).encode()).hexdigest()


def sources(args):
    return [args.source.resolve()] + [s.resolve() for s in args.extra]


def source_args(parser):
    parser.add_argument('--source', type=Path, default=ROOT)
    parser.add_argument('--extra', action='append', type=Path, default=[],
                        help='Additional project roots with A and C results')
    parser.add_argument('--output', type=Path, default=None,
                        help='Local report/cache directory')


def output_path(args):
    return (args.output or OUT).resolve()


def recordings(args):
    by_key = {}
    for folder in sources(args):
        for t in library(folder):
            by_key.setdefault(t['key'], t)
    works = {}
    for song in by_key.values():
        works.setdefault(song['work'], song)
    return list(works.values())

