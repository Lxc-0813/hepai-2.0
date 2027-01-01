"""Inference-only PyTorch implementation for the All-In-One Harmonix weights.

Reference architecture: Kim & Nam, ISMIR 2023, mir-aidj/all-in-one v1.1.0.
Only the functional heads are used. Local gathers avoid a compiled NATTEN
extension. Inference uses the actual end of the recording, with no grid snap.
"""
import math
import numpy as np
from scipy.ndimage import maximum_filter1d
import torch
import torch.nn.functional as F

LABELS = ('start', 'end', 'intro', 'outro', 'break', 'bridge', 'inst', 'solo', 'verse', 'chorus')


def neighbors(size, dilation, device):
    """Five keys per query on its own dilation lattice, shifted in at edges."""
    if size < 5*dilation:
        raise ValueError('pad the axis to at least five dilation steps')
    ticks = torch.arange(size, device=device)
    phase = ticks % dilation
    point = ticks // dilation
    last = (size-1-phase)//dilation
    first = torch.minimum((point-2).clamp_min(0), last-4)
    keys = first[:, None] + torch.arange(5, device=device)
    return keys*dilation + phase[:, None], keys-point[:, None]+4


def lattice(length, step, instruments, device):
    t, dt = neighbors(length, step, device)
    if instruments == 1:
        return t, dt
    # The instrument axis has four real keys and a padded fifth key.
    s, ds = neighbors(5, 1, device)
    index = (s[:4, None, :, None]*length + t[None, :, None, :]).reshape(-1, 25)
    bias = (ds[:4, None, :, None]*9 + dt[None, :, None, :]).reshape(-1, 25)
    return index, bias


def attend(q, k, v, bias, grid, chunk_size=16384):
    """[streams, frames, 2, 12]. Share a temporal grid across streams."""
    keys, offsets = grid
    output = []
    for a in range(0, keys.shape[0], chunk_size):
        ix, pos = keys[a:a+chunk_size], offsets[a:a+chunk_size]
        query = q[:, a:a+len(ix)].unsqueeze(2)
        dots = (query*k[:, ix]).sum(-1) / math.sqrt(q.shape[-1])
        weights = (dots + bias[pos]).softmax(2)
        output.append((v[:, ix]*weights.unsqueeze(-1)).sum(2))
    return torch.cat(output, dim=1)


def forward(state, spec, grids):
    def affine(x, name):
        return F.linear(x, state[name+'.weight'], state[name+'.bias'])

    def norm(x, name):
        return F.layer_norm(x, (x.size(-1),), state[name+'.weight'], state[name+'.bias'])

    def attention(x, prefix, step, spatial):
        streams, n, dim = x.shape
        shape = (1, 5*n, 2, 12) if spatial else (streams, n, 2, 12)
        def project(part):
            return affine(x, prefix+'.self.'+part).reshape(shape)
        q, k, v = [project(part) for part in ('query', 'key', 'value')]
        rpb = state[prefix+'.self.rpb'].flatten(1).T
        key = (n, step, spatial)
        if key not in grids:
            grids[key] = lattice(n, step, 5 if spatial else 1, x.device)
        y = attend(q, k, v, rpb, grids[key]).reshape(4, n, dim)
        return affine(y, prefix+'.output.dense')

    def block(x, prefix, dilation, spatial):
        n = x.shape[1]
        z = norm(x, prefix+'.layernorm_before')
        if spatial:
            padded = F.pad(z, (0, 0, 0, 0, 0, 1))
            skip = x+attention(padded, prefix+'.attention', 1, True)
            combined = skip
        else:
            padded = F.pad(z, (0, 0, 0, max(0, 10*dilation-n)))
            pair = [x+attention(padded, prefix+tag, step, False)[:, :n]
                    for tag, step in (('.attention', dilation), ('.attention2', 2*dilation))]
            combined = torch.cat(pair, dim=-1)
            skip = (pair[0]+pair[1])*.5
        y = norm(combined, prefix+'.layernorm_after')
        y = F.gelu(affine(y, prefix+'.intermediate.dense'))
        return skip+affine(y, prefix+'.output.dense')

    x = spec[:, None]
    for i in range(3):
        name = 'embeddings.conv'+str(i)
        x = F.conv2d(x, state[name+'.weight'], state[name+'.bias'], padding=(int(i != 1), 0))
        x = F.elu(F.max_pool2d(x, (1, 3)))
    x = norm(x.squeeze(-1).transpose(1, 2), 'embeddings.norm')
    for i in range(11):
        prefix = f'encoder.layers.{i}.'
        x = block(x, prefix+'timelayer', 2**i, False)
        x = block(x, prefix+'instlayer', 1, True)
    x = norm(x, 'norm').transpose(0, 1).reshape(len(spec[0]), 96)
    return affine(x, 'section_classifier.classifier').flatten(), affine(x, 'function_classifier.classifier')


@torch.inference_mode()
def predict(states, features, device):
    spec = torch.as_tensor(features, device=device, dtype=torch.float32)
    if spec.shape[0] != 4 or spec.shape[2] != 81:
        raise ValueError('Expected four stems and 81 bands')
    grids = {}
    outputs = [forward(w, spec, grids) for w in states]
    boundaries, functions = (torch.stack(v).mean(0) for v in zip(*outputs))
    return boundaries.sigmoid().cpu().numpy(), functions.softmax(-1).cpu().numpy()


def sections(boundary, functions, duration):
    """Peak picking with a 12s context on both sides, then label averaging."""
    if not (np.isfinite(boundary).all() and np.isfinite(functions).all()):
        raise ValueError('Non-finite model output')
    if len(boundary) != len(functions) or len(boundary) < 1:
        raise ValueError('Inconsistent frame count')
    peak = maximum_filter1d(boundary, size=2401, mode='constant')
    indices = np.flatnonzero((boundary == peak) & (peak > 0))
    cuts = [0]
    for i in indices:
        if i-cuts[-1] >= 100 and len(boundary)-i >= 100:
            cuts.append(int(i))
    cuts.append(len(boundary))
    result = []
    for a, b in zip(cuts, cuts[1:]):
        probs = functions[a:b].mean(axis=0)
        label = LABELS[int(probs.argmax())]
        if label in ('start', 'end'):
            label = 'unknown'
        result.append(dict(start=a/100, end=b/100 if b < len(boundary) else duration,
                           label=label, confidence=round(float(probs.max()), 4),
                           activation=round(float(boundary[a]), 5)))
    return result
