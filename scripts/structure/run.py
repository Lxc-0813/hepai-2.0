"""Run structure analysis in separate processes to release the GPU between stages."""
import argparse
from pathlib import Path
import subprocess
import sys

HERE = Path(__file__).resolve().parent
ROOT = HERE.parents[1]


def run():
    parser = argparse.ArgumentParser()
    parser.add_argument('--audio', type=Path, default=ROOT/'private/netease/audio')
    parser.add_argument('--manifest', type=Path)
    parser.add_argument('--device', choices=['cpu','cuda'])
    parser.add_argument('--prepare', action='store_true', help='download missing, pinned model weights')
    parser.add_argument('--benchmark', action='store_true', help='run the public CN subset instead of a private playlist')
    args = parser.parse_args()

    def step(script, *params):
        subprocess.run([sys.executable,'-B','-u',HERE/(script+'.py'),*params],check=True)

    if args.prepare:
        step('infer','--prepare')
    if args.benchmark:
        step('benchmark')
        args.audio = ROOT/'local/c-bench'
    source = ['--audio',args.audio.resolve()]
    if args.manifest and not args.benchmark:
        source += ['--manifest',args.manifest.resolve()]
    device = ['--device',args.device] if args.device else []
    for name in ('features','infer'):
        step(name,*source,*device)
    if args.benchmark:
        step('evaluate',args.audio)
    else:
        step('report',*source)


if __name__ == '__main__':
    run()
