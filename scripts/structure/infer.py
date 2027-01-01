"""Prepare pinned weights and run local section inference on the C cache."""
import argparse
import json
import time
from pathlib import Path

from features import MODELS, AUDIO, CACHE, DEMUCS, HASH, digest, inventory
from model import predict, sections
import numpy as np
import torch

REVISION = '379e5fd010b3fdd0ee8381ff8cbcfa51d70b5c19'
WEIGHTS = {
    'harmonix-fold0-0vra4ys2.pth': '0db596dfb0995f41d62f6267d76a9d54c046f1649bd35e1dbeca0c5f9a7b8acd',
    'harmonix-fold1-3ozjhtsj.pth': '607b4864eaabccd4f6951410d5ea6676666ad1cfa6ce2e18bc99f3824b77c3b7',
    'harmonix-fold2-gmgo0nsy.pth': '67c28ec7ca612d365e5fcb152f6530eb53e34c4303940afb30fd17a295c958a4',
    'harmonix-fold3-i92b7m8p.pth': '446d05672b2669cdb7d9b8bbbc228a4f3592484335a7995cca89a744e3950ddc',
    'harmonix-fold4-1bql5qo0.pth': '96327222ab9b33c005388b788ba602f529aa03cc4dde1c859c011f1004490493',
    'harmonix-fold5-x4z5zeef.pth': 'c87f162a1090290bcbb863688746784919cf912c56744fb3d81a1a7dba3b114e',
    'harmonix-fold6-x7t226rq.pth': '13e7e639bf30fcd3fa049ad863088773a4e57b06d7c68581385b3ef625c60688',
    'harmonix-fold7-qwwskhg6.pth': 'b888b7fba95efa3d5a37ca013fe7efe2741621ea9ca335e6b2723e4fd0fade57',
}


def prepare():
    from urllib.request import urlopen
    import shutil
    MODELS.mkdir(parents=True, exist_ok=True)
    for name, checksum in {**WEIGHTS, DEMUCS: HASH}.items():
        path = MODELS / name
        if path.exists() and digest(path) == checksum:
            continue
        url = ('https://dl.fbaipublicfiles.com/demucs/hybrid_transformer/' if name == DEMUCS
               else f'https://huggingface.co/taejunkim/allinone/resolve/{REVISION}/') + name
        part = path.with_suffix('.part')
        for attempt in range(3):
            try:
                with urlopen(url, timeout=120) as src, part.open('wb') as dst:
                    shutil.copyfileobj(src, dst)
                if digest(part) != checksum:
                    raise ValueError('Unexpected checkpoint ' + name)
                part.replace(path)
                break
            except OSError:
                if attempt == 2:
                    raise
                time.sleep(2)


def load_states(device):
    states = []
    for name, checksum in WEIGHTS.items():
        path = MODELS / name
        if digest(path) != checksum:
            raise ValueError('Checkpoint mismatch: ' + name)
        state = torch.load(path, map_location='cpu', weights_only=True)['state_dict']
        states.append({k: v.to(device) for k, v in state.items()})
    return states


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--prepare', action='store_true')
    parser.add_argument('--audio', type=Path, default=AUDIO)
    parser.add_argument('--manifest', type=Path)
    parser.add_argument('--device', default='cuda' if torch.cuda.is_available() else 'cpu')
    parser.add_argument('--limit', type=int)
    args = parser.parse_args()
    if args.prepare:
        prepare()
        return
    torch.set_num_threads(4)
    states = None
    files = list(inventory(args.audio, args.manifest))[:args.limit]
    failed = 0
    for i, (_, key) in enumerate(files, 1):
        output = CACHE / (key + '.sections-v1.json')
        if output.exists():
            continue
        if states is None:
            states = load_states(args.device)
        try:
            t = time.perf_counter()
            with np.load(CACHE / (key + '.features-v1.npz')) as f:
                duration = float(f['duration'])
                boundary, labels = predict(states, f['spec'], args.device)
            parts = sections(boundary, labels, duration)
            result = dict(model='All-In-One Harmonix', revision=REVISION, sections=parts,
                          duration=duration, elapsed=time.perf_counter()-t)
            tmp = output.with_suffix('.tmp')
            tmp.write_text(json.dumps(result), encoding='utf8')
            tmp.replace(output)
            print(f'{i}/{len(files)}  {len(parts)} sections  {result["elapsed"]:.2f}s', flush=True)
        except Exception as exc:
            print(i, type(exc).__name__, str(exc)[:120], flush=True)
            failed += 1
    if failed or not files:
        raise SystemExit(1)


if __name__ == '__main__':
    run()
