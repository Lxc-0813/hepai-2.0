"""Create a private, file:// playable report; aggregates require no GPU."""
import argparse
from collections import Counter
import hashlib
import json
import os
from pathlib import Path
from urllib.parse import quote

from rank import analyze, TAGS, VARIANTS

ROOT = Path(__file__).resolve().parents[2]
CACHE = ROOT / 'private/structure-c'


def audio_link(path):
    try:
        url = Path(os.path.relpath(path, CACHE)).as_posix()
    except ValueError:
        return path.resolve().as_uri()
    return quote(url, safe='/')


def summarize(songs):
    all_parts = [p for s in songs for p in s['sections']]
    counts = Counter(p['label'] for p in all_parts)
    voice = [s['sections'][i] for s in songs for i in s['orders']['independent']]
    def top(s, variant):
        return s['orders'][variant][:1]
    def winners(mode):
        return dict(Counter(s['sections'][i]['label'] for s in songs for i in top(s,mode)))
    return dict(tracks=len(songs), duration=round(sum(s['duration'] for s in songs),2),
                elapsed=round(sum(s['seconds'] for s in songs),2),
                pitchSource=dict(Counter(s['pitchSource'] for s in songs)),
                sections=len(all_parts), labels=dict(counts),
                chorusTracks=sum(any(p['label']=='chorus' for p in s['sections']) for s in songs),
                candidates=len(voice), coverage=dict(Counter(len(s['orders']['independent']) for s in songs)),
                top={m:winners(m) for m in VARIANTS},
                changed=sum(top(s,'density')!=top(s,'level') for s in songs),
                quiet=sum(p['loudness']<=.35 and (p['pitchLift'] or 0)>=3.85 for p in voice),
                busyInst=sum(p['density']>=.68 and p['label'] in ('inst','solo') for p in all_parts),
                busyRejected=sum(p['density']>=.68 and p['label'] in ('inst','solo') and bool(p['reject']) for p in all_parts),
                lowLabel=sum(p['confidence']<.5 for p in all_parts))


def make_report(audio, manifest=None):
    titles = {}
    if manifest:
        info = json.loads(manifest.read_text(encoding='utf-8-sig'))
        for r in info['rows']:
            titles[str(r['id'])] = (r.get('title'), r.get('artist'))
    songs, seen = [], set()
    for path in sorted(audio.iterdir(), key=lambda p:p.name):
        if path.suffix.lower() not in {'.mp3','.wav','.flac','.ogg'}:
            continue
        with path.open('rb') as f:
            key = hashlib.file_digest(f, 'sha256').hexdigest()
        if key in seen:
            continue
        seen.add(key)
        song = analyze(CACHE,key)
        parts = song['sections']
        if (not parts or parts[0]['start'] != 0 or parts[-1]['end'] != song['duration'] or
                any(p['start'] >= p['end'] or (i and parts[i-1]['end'] != p['start'])
                    for i,p in enumerate(parts))):
            raise ValueError('Invalid time coverage')
        name, artist = titles.get(path.stem, (None,None))
        song.update(title=name or path.stem, artist=artist or '', src=audio_link(path))
        songs.append(song)
    if not songs:
        raise ValueError('No local recordings')
    summary = summarize(songs)
    template = Path(__file__).with_name('report.html').read_text(encoding='utf8')
    payload = json.dumps(dict(summary=summary, tags=TAGS, songs=songs), ensure_ascii=False,
                         separators=(',',':'),allow_nan=False).replace('<','\\u003c')
    (CACHE/'index.html').write_text(template.replace('/*LOCAL_DATA*/',payload), encoding='utf8')
    (CACHE/'summary.json').write_text(json.dumps(summary,indent=2),encoding='utf8')
    (CACHE/'analysis.json').write_text(payload,encoding='utf8')
    return summary


if __name__ == '__main__':
    parser = argparse.ArgumentParser()
    parser.add_argument('--audio', type=Path, default=ROOT/'private/netease/audio')
    parser.add_argument('--manifest', type=Path)
    args = parser.parse_args()
    print(json.dumps(make_report(args.audio,args.manifest),indent=2))
    print(CACHE/'index.html')
