"""Local 4-stem, 100 Hz analysis input for structure detection. Never write stems."""
import argparse
import hashlib
import math
import subprocess
import sys
import time
from fractions import Fraction
from pathlib import Path

ROOT = Path(__file__).resolve().parents[2]
sys.path.insert(0, str(ROOT / 'local/c-deps'))
sys.path.insert(0, str(ROOT/'scripts/embeddings'))
from library import local_recordings

import numpy as np
import soundfile as sf
import torch
import torch.nn.functional as F

MODELS = ROOT / 'local/c-models'
CACHE = ROOT / 'private/structure-c'
AUDIO = ROOT / 'private/netease/audio'
DEMUCS = '955717e8-8726e21a.th'
HASH = '8726e21a993978c7ba086d3872e7608d7d5bfca646ca4aca459ffda844faa8b4'


def digest(path):
    with path.open('rb') as f:
        return hashlib.file_digest(f, 'sha256').hexdigest()


def inventory(folder, manifest=None):
    for path, key, _, _ in local_recordings(folder, manifest):
        yield path, key


def load_separator(device):
    from demucs.htdemucs import HTDemucs
    from demucs.states import load_model
    path = MODELS / DEMUCS
    if digest(path) != HASH:
        raise ValueError('HTDemucs checkpoint mismatch')
    allowed = [HTDemucs, Fraction, np.core.multiarray.scalar, np.dtype,
               type(np.dtype('float64')), type(np.dtype('float32')), type(np.dtype('int64'))]
    with torch.serialization.safe_globals(allowed):
        pack = torch.load(path, map_location='cpu', weights_only=True)
    model = load_model(pack).eval().to(device)
    if model.sources != ['drums', 'bass', 'other', 'vocals']:
        raise ValueError('Unexpected stem order')
    return model


def filters():
    # Equal-tempered logarithmic triangular bank. Merge centers that fall
    # into the same FFT bin, and normalize each triangle by its area.
    semitones = np.arange(math.ceil(12*np.log2(30/440)), math.floor(12*np.log2(17000/440))+1)
    bins = np.unique(np.rint(440 * 2.**(semitones/12) * 2048/44100))
    x = np.arange(1024)[:, None]
    lo, mid, hi = bins[:-2], bins[1:-1], bins[2:]
    triangles = np.maximum(0, np.minimum((x-lo)/(mid-lo), (hi-x)/(hi-mid)))
    return torch.tensor(triangles / triangles.sum(axis=0), dtype=torch.float32)


def spectra(waves):
    # Non-periodic Hann window centered on each 10ms tick.
    bank = filters().to(waves.device)
    window = torch.hann_window(2048, periodic=False, device=waves.device)
    parts = []
    frames = math.ceil(waves.shape[1]/441)
    padded = F.pad(waves, (1024, 1024))
    for i in range(0, frames, 2048):
        end = min(i+2048, frames)
        chunk = padded[:, i*441:(end-1)*441+2048]
        mag = torch.stft(chunk, 2048, 441, window=window, center=False,
                         return_complex=True)[:, :-1].abs().transpose(1, 2)
        parts.append(torch.log10(1 + mag @ bank))
    return torch.cat(parts, dim=1)


@torch.inference_mode()
def measure(model, path, device, *, keep_vocal=False):
    from demucs.apply import apply_model
    audio, rate = sf.read(path, always_2d=True, dtype='float32')
    if rate != 44100:
        import soxr
        audio = soxr.resample(audio, rate, 44100)
    if len(audio) < 44100 * 5 or len(audio) > 44100 * 600:
        raise ValueError('Expected 5 to 600 seconds')
    stereo = torch.from_numpy(audio.T[:2].copy()).to(device).expand(2, -1)
    mix = stereo.mean(0)
    mean, scale = mix.mean(), mix.std().clamp_min(1e-7)
    stems = apply_model(model, ((stereo-mean)/scale)[None], device=device,
                        shifts=0, overlap=.25, split=True, progress=False)[0]
    stems.mul_(scale).add_(mean)
    mono = stems.mean(1)
    peaks = stems.abs().amax(dim=(1, 2)).clamp_min(.99)
    del stems
    # Match the per-stem clipping protection in the reference demixer.
    spec = spectra((mono/peaks[:, None]*.99)[[1, 0, 2, 3]])
    # In addition to the model inputs cache physical features for the
    # ablation. No audio can be played from the report without the originals.
    backing = mono[:3].sum(0)
    bands = spectra(torch.stack([mix, backing]))
    block = torch.stack([mix, backing, mono[3]]).unfold(1, 22050, 22050)
    level = 10*torch.log10(block.square().mean(-1).clamp_min(1e-10))
    n = level.shape[1]
    power = (10**bands[:, :n*50]-1).square().reshape(2, n, 50, 81).mean(2)
    result = dict(duration=len(audio)/44100, spec=spec.cpu().numpy().astype('float16'),
                  level=level.cpu().numpy(), power=power.cpu().numpy())
    if keep_vocal:
        import soxr
        result['vocal'] = soxr.resample(mono[3].cpu().numpy(), 44100, 24000)
    if not (ROOT / 'private/phrase-features' / (digest(path)+'.json')).exists():
        # The existing A cache is preferable for comparisons on the same songs.
        # On new recordings use the project's extractor on the Demucs vocals.
        import soxr
        samples = soxr.resample(mono[3].cpu().numpy(), 44100, 12000)
        raw = subprocess.run(['node', str(Path(__file__).with_name('pitch.cjs'))],
                             input=samples.astype('<f4').tobytes(), capture_output=True, check=True)
        result['freq'] = np.frombuffer(raw.stdout, dtype='<f4')
    return result


def run():
    p = argparse.ArgumentParser()
    p.add_argument('--audio', type=Path, default=AUDIO)
    p.add_argument('--manifest', type=Path)
    p.add_argument('--device', default='cuda' if torch.cuda.is_available() else 'cpu')
    p.add_argument('--limit', type=int)
    args = p.parse_args()
    torch.set_num_threads(4)
    torch.manual_seed(1)
    CACHE.mkdir(exist_ok=True, parents=True)
    model = None
    errors = 0
    files = list(inventory(args.audio, args.manifest))[:args.limit]
    for i, (path, key) in enumerate(files, 1):
        out = CACHE / (key + '.features-v1.npz')
        if out.exists():
            with np.load(out) as cached:
                if 'freq' in cached or (ROOT/'private/phrase-features'/(key+'.json')).exists():
                    continue
        if model is None:
            model = load_separator(args.device)
        t = time.perf_counter()
        try:
            values = measure(model, path, args.device)
            tmp = out.with_suffix('.tmp.npz')
            np.savez(tmp, **values, elapsed=time.perf_counter()-t)
            tmp.replace(out)
            print(f'{i}/{len(files)}  {values["duration"]:.1f}s  {time.perf_counter()-t:.1f}s', flush=True)
        except Exception as exc:
            errors += 1
            print(i, type(exc).__name__, str(exc)[:150], flush=True)
            if errors >= 3:
                raise
    if errors:
        raise SystemExit(1)


if __name__ == '__main__':
    run()
