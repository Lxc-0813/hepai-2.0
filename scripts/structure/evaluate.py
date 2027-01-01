"""C evaluation. Only explicitly annotated highlights count toward highlight hits."""
import argparse
import hashlib
import json
import math
from pathlib import Path

import numpy as np
from rank import analyze, VARIANTS

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / 'private/structure-c'


def matches(ref, pred, tolerance):
    i = j = hits = 0
    while i < len(ref) and j < len(pred):
        if pred[j] < ref[i]-tolerance:
            j += 1
        elif ref[i] < pred[j]-tolerance:
            i += 1
        else:
            hits += 1
            i += 1
            j += 1
    return hits


def reference_hits(parts, order, labels):
    # At least half of the predicted segment must overlap the target
    # intervals (unioned on the original timeline). No credit for grazing.
    merged = []
    for a, b in sorted(labels):
        if not (math.isfinite(a) and math.isfinite(b) and 0 <= a < b):
            raise ValueError('Invalid reference interval')
        if merged and a <= merged[-1][1]:
            merged[-1][1] = max(b, merged[-1][1])
        else:
            merged.append([a, b])
    def hit(p):
        total = sum(max(0, min(p['end'], b)-max(p['start'], a)) for a, b in merged)
        return total >= .5*(p['end']-p['start'])
    return [int(any(hit(parts[i]) for i in order[:k])) for k in (1, 3)]


def evaluate(records):
    pairs = []
    boundaries = []
    hits = {tag: {v: [] for v in VARIANTS} for tag in ('chorus', 'highlight')}
    for song, reference in records:
        parts = song['sections']
        labels = reference.get('labels', [])
        if labels:
            # The annotated end can intentionally omit trailing silence.
            end = labels[-1]['start']
            if (labels[-1]['label'] != 'end' or end > song['duration']+.15 or
                    abs(reference.get('duration', end)-song['duration']) > .25):
                raise ValueError('Reference and recording clocks disagree')
            boundaries.append(([v['start'] for v in labels[1:-1]], [s['start'] for s in parts[1:] if s['start'] < end]))
            for a, b in zip(labels, labels[1:]):
                for p in parts:
                    secs = min(b['start'], p['end']) - max(a['start'], p['start'])
                    if secs > 0:
                        truth = {'pre-chorus':'verse'}.get(a['label'], a['label'])
                        pred = {'solo':'inst', 'break':'inst'}.get(p['label'], p['label'])
                        pairs.append((truth, pred, secs))
        for tag in hits:
            if tag == 'highlight':
                intervals = reference.get('highlights', [])
            else:
                intervals = [(a['start'], b['start']) for a, b in zip(labels, labels[1:]) if a['label']=='chorus']
            if intervals:
                for mode in VARIANTS:
                    hits[tag][mode].append(reference_hits(parts, song['orders'][mode], intervals))
    result = {}
    for tag, modes in hits.items():
        n = len(modes[VARIANTS[0]])
        result[tag] = {'tracks': n, 'hitsAt1And3': {m: np.sum(v, axis=0).tolist() for m,v in modes.items()} if n else None}
    if boundaries:
        total = sum(len(r)+len(p) for r, p in boundaries)
        result['boundaryF1'] = {str(t):round(2*sum(matches(r,p,t) for r,p in boundaries)/total,4)
                                if total else None for t in (.5,1,3)}
    if pairs:
        result['durationAccuracy'] = round(sum(t for a,b,t in pairs if a==b)/sum(t for _,_,t in pairs),4)
        result['accuracyWithUnknownAsSilence'] = round(sum(t for a,b,t in pairs if a==b or
            (a=='silence' and b=='unknown'))/sum(t for _,_,t in pairs),4)
        result['functionF1'] = {}
        for name in sorted(set(a for a,b,t in pairs)):
            tp = sum(t for a,b,t in pairs if a==b==name)
            denom = sum(t*((a==name)+(b==name)) for a,b,t in pairs)
            result['functionF1'][name] = round(2*tp/denom,4)
    return result


def main():
    p = argparse.ArgumentParser()
    p.add_argument('folder', type=Path)
    args = p.parse_args()
    references = json.loads((args.folder/'references.json').read_text(encoding='utf8'))
    records = []
    for ref in references:
        with (args.folder/Path(ref['audio_path']).name).open('rb') as f:
            key = hashlib.file_digest(f,'sha256').hexdigest()
        records.append((analyze(CACHE,key),ref))
    print(json.dumps(evaluate(records), ensure_ascii=False, indent=2))


if __name__ == '__main__':
    main()
