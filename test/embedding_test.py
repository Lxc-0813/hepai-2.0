import sys
import tempfile
import json
import unittest
from pathlib import Path
import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts/embeddings'))
from neighbors import personal_data, select_works
from library import local_recordings
from report import f1_data


class PersonalMatches(unittest.TestCase):
    def setUp(self):
        titles = ['春', '春（翻唱）', '夏', '秋']
        songs = [dict(key=str(i), title=t, duration=30, index=i) for i, t in enumerate(titles)]
        phrases = [dict(song=i, start=3, end=7, title=t, src='') for i, t in enumerate(titles)]
        sections = [dict(song=0, start=0, end=1)] + phrases
        self.meta = dict(songs=songs, phrases=phrases, sections=sections)
        vec = np.array([[1, 0], [1, 0], [0, 1], [.99, .02]], dtype='float32')
        self.arrays = dict(full_mix=vec, phrases=vec, sections=np.vstack(([[0., -1.]], vec)))

    def test_same_work_removed_and_short_section_uses_matching_vector(self):
        meta, data = select_works(self.meta, self.arrays)
        self.assertEqual([s['title'] for s in meta['songs']], ['春', '夏', '秋'])
        for kind, view in personal_data(meta, data).items():
            self.assertEqual(view['count'], 3)
            self.assertEqual(view['compared'], 3)
            self.assertEqual(len(view['pairs']), 3)
            winner = view['pairs'][0]
            self.assertEqual((winner['a'], winner['b']), (0, 2))
            self.assertGreater(winner['similarity'], .99)
            if kind == 'full':
                self.assertEqual(winner['moments'], [0, 2])
        self.assertEqual(len(f1_data(meta, data, 1)['items']), 3)

    def test_same_playlist_order_for_structure_and_cached_vectors(self):
        for i, song in enumerate(self.meta['songs']):
            song['id'] = str(i)
        order = {'2': 0, '1': 1, '0': 2, '3': 3}
        meta, data = select_works(self.meta, self.arrays, order)
        self.assertEqual([s['id'] for s in meta['songs']], ['2', '1', '3'])
        for kind in ('phrases', 'sections'):
            self.assertEqual([p['song'] for p in meta[kind]], [0, 1, 2])
            np.testing.assert_array_equal(data[kind], data['full_mix'])
        with tempfile.TemporaryDirectory() as root:
            manifest = Path(root)/'list.json'
            manifest.write_text(json.dumps(dict(rows=[self.meta['songs'][int(k)] for k in order])))
            for name in order:
                (Path(root)/(name+'.wav')).write_bytes(name.encode())
            self.assertEqual([p.stem for p, *_ in local_recordings(Path(root), manifest)], ['2','1','3'])

    def test_empty_sections_and_phrases(self):
        for kind in ('sections', 'phrases'):
            self.meta[kind] = []
            self.arrays[kind] = np.empty((0, 2))
        views = personal_data(*select_works(self.meta, self.arrays))
        self.assertEqual(views['sections']['count'], 0)
        self.assertEqual(views['phrases']['pairs'], [])
        self.assertEqual(views['full']['compared'], 3)


if __name__ == '__main__':
    unittest.main()
