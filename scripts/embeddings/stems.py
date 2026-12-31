"""Optional local HTDemucs preparation. No source files are changed."""
import argparse
from fractions import Fraction
import sys
import time

from library import digest, output_path, recordings, source_args

import numpy as np
import soundfile as sf
import soxr
import torch

MODEL = '955717e8-8726e21a.th'
CHECK = '8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4'


def separator(source, device):
    sys.path.insert(0, str(source / 'local/c-deps'))
    from demucs.htdemucs import HTDemucs
    from demucs.states import load_model
    path = source / 'local/c-models' / MODEL
    if digest(path) != CHECK:
        raise ValueError('Invalid HTDemucs weights')
    safe = [HTDemucs, Fraction, np.core.multiarray.scalar, np.dtype,
            type(np.dtype('float64')), type(np.dtype('float32')), type(np.dtype('int64'))]
    with torch.serialization.safe_globals(safe):
        pack = torch.load(path, map_location='cpu', weights_only=True)
    model = load_model(pack).eval().to(device)
    if model.sources != ['drums','bass','other','vocals']:
        raise ValueError('Unexpected instrument order')
    return model


@torch.inference_mode()
def vocal(model, path, device):
    from demucs.apply import apply_model
    audio, rate = sf.read(path, always_2d=True, dtype='float32')
    if rate != 44100:
        audio = soxr.resample(audio, rate, 44100)
    stereo = torch.from_numpy(audio.T[:2].copy()).to(device).expand(2, -1)
    mix = stereo.mean(0)
    mu, std = mix.mean(), mix.std().clamp_min(1e-7)
    stems = apply_model(model, ((stereo-mu)/std)[None], device=device,
                        shifts=0, overlap=.25, split=True, progress=False)[0]
    v = stems[3].mean(0).mul_(std).add_(mu).cpu().numpy()
    return soxr.resample(v, 44100, 24000)


if __name__ == '__main__':
    ap = argparse.ArgumentParser()
    source_args(ap)
    ap.add_argument('--device', default='cuda')
    args = ap.parse_args()
    torch.set_num_threads(4)
    songs = recordings(args)
    STAGE = output_path(args) / 'staging-htdemucs-24k-v1'
    STAGE.mkdir(exist_ok=True, parents=True)
    model = separator(args.source, args.device)
    start = time.monotonic()
    for i,t in enumerate(songs,1):
        out = STAGE / (t['key']+'.npy')
        if not out.exists():
            v = vocal(model, t['file'], args.device)
            tmp = out.with_suffix('.tmp.npy')
            np.save(tmp, v)
            tmp.replace(out)
        print(i, len(songs), round(time.monotonic()-start,1), flush=True)

