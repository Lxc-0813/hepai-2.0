"""Optional fixed SongFormBench-CN research subset. No personal data is read."""
import hashlib
import json
from pathlib import Path
import time
from urllib.request import urlopen

REV = 'acd574ecbf666be535b0d051b71936f6ec9956ec'
DATASET = 'ASLP-lab/SongFormBench'
BASE = f'https://huggingface.co/datasets/{DATASET}/resolve/{REV}/'
FOLDER = Path(__file__).resolve().parents[2]/'local/c-bench'


def fetch(url):
    for i in range(3):
        try:
            with urlopen(url, timeout=120) as source:
                return source.read()
        except OSError:
            if i == 2:
                raise
            time.sleep(1+i)


def prepare():
    FOLDER.mkdir(parents=True, exist_ok=True)
    meta = json.loads(fetch(f'https://huggingface.co/api/datasets/{DATASET}/revision/{REV}?blobs=true'))
    hashes = {f['rfilename']: f['lfs']['sha256'] for f in meta['siblings'] if f.get('lfs')}
    records = map(json.loads, fetch(BASE+'data/SongFormBench.jsonl').splitlines())
    subset = sorted((s for s in records if s['id'].startswith('BC_')),key=lambda s:s['id'])[:10]
    if len(subset) != 10:
        raise ValueError('Incomplete benchmark index')
    for record in subset:
        name = record['audio_path']
        path = FOLDER/Path(name).name
        if path.exists() and hashlib.sha256(path.read_bytes()).hexdigest() == hashes[name]:
            continue
        data = fetch(BASE+name)
        if hashlib.sha256(data).hexdigest() != hashes[name]:
            raise ValueError('Benchmark checksum mismatch')
        path.write_bytes(data)
    (FOLDER/'references.json').write_text(json.dumps(subset),encoding='utf8')


if __name__ == '__main__':
    prepare()
