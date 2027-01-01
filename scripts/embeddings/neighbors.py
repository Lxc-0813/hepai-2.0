"""Within-library MERT matches. Keep at most one winning interval per work pair."""
import numpy as np
from sklearn.preprocessing import normalize
from library import work_id


def select_works(meta, arrays, order=None):
    """Apply the same recording mask to every interval and its vector."""
    keep, seen, songs = {}, set(), []
    if len(meta['songs']) != len(arrays['full_mix']):
        raise ValueError('Song count differs from vector count')
    indices = range(len(meta['songs']))
    if order is not None:
        indices = sorted(indices, key=lambda i: order.get(str(meta['songs'][i]['id']), float('inf')))
    for i in indices:
        song = meta['songs'][i]
        work = work_id(song['title']) or song['key']
        if work in seen or song['key'] in seen:
            continue
        seen.update([work, song['key']])
        keep[i] = len(songs)
        songs.append(dict(song, index=len(songs), mix_index=len(songs), work=work))
    out = dict(songs=songs)
    vectors = dict(full_mix=arrays['full_mix'][list(keep)])
    for kind in ('phrases', 'sections'):
        if len(meta[kind]) != len(arrays[kind]):
            raise ValueError('Interval count differs from vector count')
        ids = [i for i, item in enumerate(meta[kind]) if item['song'] in keep]
        ids.sort(key=lambda i: keep[meta[kind][i]['song']])
        out[kind] = [dict(meta[kind][i], index=j, song=keep[meta[kind][i]['song']])
                     for j, i in enumerate(ids)]
        vectors[kind] = arrays[kind][ids]
    return out, vectors


def personal_view(meta, vectors, kind, seed=43109, limit=12):
    from report import coords
    songs = meta['songs']
    source = songs if kind == 'full' else meta[kind]
    if len(source) != len(vectors):
        raise ValueError('Interval count differs from vector count')
    keep = [i for i, item in enumerate(source)
            if kind != 'sections' or item['end'] - item['start'] >= 3]
    if not keep:
        return dict(points=[], pairs=[], count=0, compared=0)
    x = normalize(np.asarray(vectors[keep], dtype='float32'))
    xy, _, _ = coords(x, seed)
    points, works = [], {}
    for i, k in enumerate(keep):
        item = source[k]
        song = k if kind == 'full' else item['song']
        key = work_id(songs[song]['title']) or str(song)
        works.setdefault(key, []).append(i)
        points.append(dict(song=song, start=item.get('start', 0),
                           end=item.get('end', songs[song]['duration']),
                           x=round(float(xy[i, 0]), 6), y=round(float(xy[i, 1]), 6)))
    # Compare in blocks, retaining one maximum per distinct pair. Memory is
    # bounded by a block of scores, not a square matrix of all phrases.
    groups = list(works.values())
    best = []
    for i, ids in enumerate(groups[:-1]):
        scores = x[ids] @ x.T
        for other in groups[i+1:]:
            block = scores[:, other]
            a, b = divmod(int(block.argmax()), len(other))
            best.append((float(block[a, b]), ids[a], other[b]))
        best = sorted(best, reverse=True)[:limit]
    pairs = [dict(a=a, b=b, similarity=min(1., score)) for score, a, b in best]
    return dict(points=points, pairs=pairs, count=len(points),
                compared=len(groups)*(len(groups)-1)//2)


def personal_data(meta, arrays, seed=43109):
    views = {name: personal_view(meta, arrays[field], name, seed) for name, field in
             [('full', 'full_mix'), ('sections', 'sections'), ('phrases', 'phrases')]}
    # Rank by the whole song but play the closest phrase from each work.
    if len(meta['phrases']):
        x = normalize(arrays['phrases'])
        phrases = {}
        for i, item in enumerate(meta['phrases']):
            phrases.setdefault(item['song'], []).append(i)
        for pair in views['full']['pairs']:
            a, b = phrases.get(pair['a']), phrases.get(pair['b'])
            if a and b:
                i, j = divmod(int((x[a] @ x[b].T).argmax()), len(b))
                pair['moments'] = [a[i], b[j]]
    return views
