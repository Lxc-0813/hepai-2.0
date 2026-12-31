"""Track-local high point hypotheses. Scores are ranking signals, not probabilities."""
import json
import numpy as np
from scipy.ndimage import median_filter

TAGS = {'intro': '前奏', 'verse': '主歌', 'chorus': '副歌', 'bridge': '桥段',
        'inst': '间奏', 'solo': '独奏', 'outro': '尾奏', 'break': '过渡', 'unknown': '未定'}
VARIANTS = ('structure', 'level', 'density', 'independent')


def robust(x, floor):
    """Saturating scale relative to this recording, resistant to loud outliers."""
    center = np.median(x)
    width = max(floor, np.percentile(x, 85) - np.percentile(x, 15))
    return np.clip(.5 + (x - center) / width, 0, 1)


def richness(power):
    # Per-band floor and a *relative* threshold. An isolated transient must
    # survive 2.5s median filtering to have much effect on section ranking.
    total = power.sum(axis=1, keepdims=True)
    noise = np.percentile(power, 10, axis=0)
    frac = power / np.maximum(total, 1e-8)
    active = (power > np.maximum(noise*2, 1e-8)) & (frac > .001)
    breadth = active.mean(axis=1)
    entropy = -(frac*np.log(np.maximum(frac, 1e-9))).sum(axis=1)/np.log(power.shape[1])
    balance = np.stack([active[:, i:i+27].mean(1) for i in (0, 27, 54)]).min(0)
    return median_filter(.55*breadth + .30*entropy + .15*balance, size=5, mode='nearest')


def pitch_summary(freq, step, offset, level):
    # Bin only reliable frames, and require independently measured vocal
    # presence so drum harmonics cannot create a strong sung high point.
    out = np.full(level.shape[1], np.nan)
    ts = (np.arange(len(freq))*step + offset)*2
    edges = np.searchsorted(ts, np.arange(len(out)+1))
    for i, (a, b) in enumerate(zip(edges, edges[1:])):
        if level[2, i] < max(-53, level[0, i]-19):
            continue
        valid = freq[a:b]
        valid = valid[(valid > 75) & (valid < 1000)]
        if len(valid) >= 4:
            out[i] = 69 + 12*np.log2(np.median(valid)/440)
    return out


def repetition(left, right):
    # Match only similarly long sections, away from one another. Never infer
    # melodic repetition from accompaniment or identical labels alone.
    if min(len(left), len(right)) < .76*max(len(left), len(right)):
        return 0.
    def coarse(x):
        return x[np.rint(np.linspace(0, len(x)-1, 32)).astype(int)]
    a, b = coarse(left), coarse(right)
    mask = np.isfinite(a) & np.isfinite(b)
    if mask.sum() < 16:
        return 0.
    a, b = a[mask], b[mask]
    if min(np.std(a), np.std(b)) < 1.0:
        return 0.
    delta = a - b
    error = np.abs(delta - np.median(delta))
    shape = np.corrcoef(a, b)[0, 1]
    return float(np.clip(shape, 0, 1)*np.mean(error <= 2.0)*np.sqrt(mask.mean()))


def rank(sections, pitch, level, power):
    n = len(pitch)
    if n < 1 or level.shape != (3, n) or power.shape != (2, n, 81):
        raise ValueError('Inconsistent half-second features')
    sections = [dict(s) for s in sections]
    voice = np.isfinite(pitch)
    center = np.median(pitch[voice]) if voice.any() else 0.
    high = np.where(voice, np.clip((pitch-center+1)/6, 0, 1), 0.)
    dense = robust(.3*richness(power[0])+.7*richness(power[1]), .12)
    loud = robust(level[0], 6.)
    parts = []
    for s in sections:
        a, b = min(n-1, round(2*s['start'])), min(n, round(2*s['end']))
        parts.append(slice(a, max(b, a+1)))
    previous_high = None
    for i, (s, part) in enumerate(zip(sections, parts)):
        x = pitch[part]
        valid = x[np.isfinite(x)]
        amount = len(valid)/len(x)
        duration = s['end']-s['start']
        peak = float(np.percentile(valid, 80)) if len(valid) else center
        rise = peak - previous_high if previous_high is not None else 0.
        previous_high = peak if len(valid) >= 6 and amount >= .32 else None
        others = [(repetition(x, pitch[p]), j) for j, p in enumerate(parts)
                  if abs(i-j) > 1 and min(len(x), p.stop-p.start) >= 16]
        repeat, peer = max(others, default=(0., -1))
        strength = s['confidence']
        prior = {'chorus': .95, 'bridge': .60, 'verse': .38, 'outro': .22,
                 'unknown': .24, 'intro': .18}.get(s['label'], .12)
        structural = .5 + (prior-.5)*strength
        lift = float(np.clip((peak-center)/7, 0, 1))
        contrast = float(np.clip(rise/5, 0, 1))
        sustain = float(high[part].mean())
        vocal = .23*lift + .13*contrast + .20*sustain + .18*amount + .26*repeat
        basic = .69*vocal + .31*structural
        loudness = float(loud[part].mean())
        density = float(dense[part].mean())
        prior_density = float(dense[parts[i-1]].mean()) if i else density
        # Density and volume can reorder good candidates, never qualify them.
        with_level = .90*basic + .10*loudness
        full = .87*with_level + .09*density + .04*np.clip(density-prior_density, 0, 1)
        # Primary ranking holds boundaries fixed but removes the chorus
        # prior. A segment can be a highlight without being labelled chorus.
        independent = .82*vocal + .07*loudness + .07*density + .04*np.clip(density-prior_density, 0, 1)
        reject = ('乐段短于 6 秒' if duration < 6 else
                  '有效主唱不足' if amount < .32 or len(valid) < 6 else
                  '伴奏占主导' if np.median(level[2, part]-level[1, part]) < -12 else '')
        reasons = []
        if repeat >= .42:
            reasons.append(f'与第 {peer+1} 段人声走向相近')
        if lift >= .55:
            reasons.append(f'高音区高出全曲中位音 {peak-center:.1f} 个半音')
        if contrast >= .55 and i:
            reasons.append(f'高音区较前段抬升 {rise:.1f} 个半音')
        if sustain >= .45:
            reasons.append('较长时间保持高音')
        if density >= .68:
            reasons.append('伴奏频带较丰富')
        if loudness <= .35 and lift >= .55:
            reasons.append('音量偏低，仍有人声高点')
        if not reasons:
            reasons.append(f'识别到主唱的时长约占 {amount:.0%}')
        if amount >= .8:
            reasons.append('主唱持续突出')
        s.update(id=i, scores={k: round(float(v), 5) for k, v in zip(VARIANTS, (basic, with_level, full, independent))},
                 coverage=round(amount, 3), pitchLift=round(float(peak-center), 2) if len(valid) else None,
                 repeat=round(repeat, 3), peer=peer if repeat >= .42 else None,
                 loudness=round(loudness, 3), density=round(density, 3),
                 reject=reject, reasons=reasons)
    orders = {}
    for mode in VARIANTS:
        ranked = sorted((s for s in sections if not s['reject']), key=lambda s: -s['scores'][mode])
        selected = []
        for s in ranked:
            # Prefer different moments; consecutive same-label segments and
            # close repeats should not crowd out every other section.
            if any((abs(j-s['id']) == 1 and abs(s['start']-sections[j]['start']) < 20)
                   or repetition(pitch[parts[j]], pitch[parts[s['id']]]) >= .72 for j in selected):
                continue
            selected.append(s['id'])
            if len(selected) == 3:
                break
        orders[mode] = selected
    return sections, orders


def analyze(cache, key):
    prediction = json.loads((cache/(key+'.sections-v1.json')).read_text(encoding='utf8'))
    with np.load(cache/(key+'.features-v1.npz')) as data:
        duration = float(data['duration'])
        prior = cache.parent / 'phrase-features' / (key+'.json')
        if prior.exists():
            pitch_data = json.loads(prior.read_text(encoding='utf8'))
            if abs(pitch_data['duration'] - duration) > .15:
                raise ValueError('Different audio clocks')
            freq, step, offset = np.array(pitch_data['freq']), pitch_data['step'], pitch_data['offset']
            source = 'A'
        else:
            freq, step, offset = data['freq'], .03, 272/12000
            source = 'Demucs'
        level = data['level']
        pitch = pitch_summary(freq, step, offset, level)
        parts, orders = rank(prediction['sections'], pitch, level, data['power'])
        return dict(duration=duration, sections=parts, orders=orders, pitchSource=source,
                    seconds=round(float(data['elapsed'])+prediction['elapsed'], 2),
                    envelope=np.clip((level[0]+48)*2, 0, 100).astype(int).tolist())
