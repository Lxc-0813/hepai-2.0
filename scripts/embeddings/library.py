"""Join A and C by recording content, never by playlist position."""
import hashlib
import json
from pathlib import Path
import re
from urllib.parse import unquote

ROOT = Path(__file__).resolve().parents[2]
OUT = ROOT / 'private/phrase-f'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def read(path):
    return json.loads(path.read_text(encoding='utf-8-sig'))


def work_id(title):
    # Conservative fallback. Use an explicit work id for alternate titles/covers.
    return re.sub(r'\s+', '', re.split(r'[（(]', title)[0]).casefold() or title


def library(source):
    a = read(source / 'private/phrase-a/boundaries.json')
    cfile = source / 'private/structure-c/analysis.json'
    c = read(cfile)
    phrases = {s['key']: s['rules'] for s in a['measurements']}
    result = []
    for t in c['songs']:
        p = (cfile.parent / unquote(t['src'])).resolve()
        key = digest(p)
        lines = [dict(start=x['start'], end=x['end'], label='phrase')
                 for x in phrases[key] if not x['reject']]
        parts = [dict(start=x['start'], end=x['end'], label=x['label'])
                 for x in t['sections']]
        for seq in (lines, parts):
            if any(not 0 <= x['start'] < x['end'] <= t['duration']+.05 or
                   (j and x['start'] < seq[j-1]['end']-.001) for j, x in enumerate(seq)):
                raise ValueError(f"Invalid intervals: {p.name}")
        if not parts or not lines:
            raise ValueError(f"Missing A/C features: {p.name}")
        result.append(dict(key=key, id=p.stem, title=t['title'], artist=t['artist'],
                           duration=t['duration'], work=work_id(t['title']), file=p,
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
    return list(by_key.values())

