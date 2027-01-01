"""Synthetic C tests. No network, music files, model weights or GPU required."""
import sys
import unittest
from pathlib import Path
import numpy as np
import torch

sys.path.insert(0, str(Path(__file__).resolve().parents[1]/'scripts/structure'))
from features import filters, spectra
from model import neighbors, lattice, attend, sections
from rank import repetition, rank, richness, pitch_summary
from evaluate import matches, reference_hits, evaluate


class ModelTests(unittest.TestCase):
    def test_padded_dilation_and_relative_offsets(self):
        for n, d in [(5,1),(10,2),(37,4),(109,19)]:
            ix, pos = neighbors(n,d,'cpu')
            for i in range(n):
                lane = list(range(i%d,n,d))
                a = min(max(0,lane.index(i)-2),len(lane)-5)
                self.assertEqual(ix[i].tolist(),lane[a:a+5])
                self.assertEqual(pos[i].tolist(),[(v-i)//d+4 for v in lane[a:a+5]])

    def test_attention_matches_direct_computation_with_partial_chunk(self):
        torch.manual_seed(9)
        for spatial in [False, True]:
            length = 13
            grid = lattice(length, 1 if spatial else 2, 5 if spatial else 1, 'cpu')
            streams = 1 if spatial else 4
            n = length*5 if spatial else length
            q,k,v = torch.randn(3,streams,n,2,12)
            b = torch.randn(81 if spatial else 9,2)
            actual = attend(q,k,v,b,grid,chunk_size=11)
            self.assertEqual(actual.size(1), length*(4 if spatial else 1))
            for row in (0, 3, actual.size(1)-1):
                for head in (0,1):
                    ix, offsets = grid[0][row],grid[1][row]
                    weights = k[0,ix,head]@q[0,row,head]/np.sqrt(12)+b[offsets,head]
                    expected = weights.softmax(0)@v[0,ix,head]
                    torch.testing.assert_close(actual[0,row,head], expected)

    def test_filter_shape_normalization_and_centered_clock(self):
        self.assertEqual(tuple(filters().shape),(1024,81))
        torch.testing.assert_close(filters().sum(0),torch.ones(81))
        data = spectra(torch.zeros(4,44101))
        self.assertEqual(tuple(data.shape),(4,101,81))
        self.assertEqual(data.abs().max(),0)

    def test_short_edges_near_duplicate_peaks_and_label_order(self):
        x = np.zeros(4800)
        x[[0,1500,1501,3300,4790]] = [.6,.9,.8,.95,.7]
        labels = np.zeros((4800,10))
        labels[:1500,2] = 1
        labels[1500:3300,8] = 1
        labels[3300:,9] = 1
        result = sections(x, labels, 47.994)
        self.assertEqual([s['label'] for s in result], ['intro','verse','chorus'])
        self.assertEqual([s['start'] for s in result], [0,15,33])
        self.assertEqual(result[-1]['end'],47.994)
        self.assertEqual(len(sections(np.zeros_like(x),labels,48)),1)
        with self.assertRaises(ValueError):
            sections(x*np.nan,labels,48)


class HighlightTests(unittest.TestCase):
    def fixture(self):
        parts=[dict(start=i*15,end=(i+1)*15,label=label,confidence=.94)
               for i,label in enumerate(['verse','inst','bridge','chorus'])]
        pitch = np.r_[np.full(30,55.),np.full(30,np.nan),np.full(30,65.),np.full(30,58.)]
        level = np.full((3,120),-20.)
        level[:,30:60] = -6
        level[2,30:60] = -90
        level[:,60:90] = -36
        power = np.zeros((2,120,81))
        power[:,30:60] = 1.
        return parts,pitch,level,power

    def test_quiet_high_peak_survives_busy_interlude(self):
        parts,orders=rank(*self.fixture())
        self.assertEqual(orders['independent'][0],2)
        self.assertLessEqual(parts[2]['loudness'],.35)
        self.assertGreater(parts[1]['density'],.68)
        self.assertTrue(parts[1]['reject'])
        for candidates in orders.values():
            self.assertNotIn(1,candidates)
            self.assertLessEqual(len(candidates),3)

    def test_default_ranking_ignores_label_prior(self):
        parts,pitch,level,power=self.fixture()
        _,before=rank(parts,pitch,level,power)
        for s in parts:
            s['label']='outro'
        _,after=rank(parts,pitch,level,power)
        self.assertEqual(before['independent'],after['independent'])

    def test_no_voice_abstains_and_no_false_pitches_from_backing(self):
        parts,_,level,power=self.fixture()
        level[2,:]=-90
        pitch=pitch_summary(np.full(2000,440.),.03,0,level)
        self.assertFalse(np.isfinite(pitch).any())
        _,orders=rank(parts,pitch,level,power)
        self.assertTrue(all(not v for v in orders.values()))

    def test_isolated_transient_rejected_and_scale_invariance(self):
        x=np.zeros((101,81))
        x[50]=5
        np.testing.assert_equal(richness(x),np.zeros(101))
        noise=np.random.default_rng(451).uniform(.1,2,(120,81))
        np.testing.assert_allclose(richness(noise),richness(noise*10),atol=1e-6)

    def test_repetition_requires_voiced_shape(self):
        line=np.linspace(50,60,40)
        self.assertAlmostEqual(repetition(line,line+4),1)
        self.assertEqual(repetition(line,line[::-1]),0)
        self.assertEqual(repetition(line,np.ones(40)),0)
        self.assertEqual(repetition(line,np.full(40,np.nan)),0)

    def test_one_to_one_boundaries_and_separate_hit_targets(self):
        self.assertEqual(matches([2,5],[1.8,2,5.3],.5),2)
        parts,orders=rank(*self.fixture())
        self.assertEqual(reference_hits(parts,[2,3],[(45,60)]),[0,1])
        self.assertEqual(reference_hits(parts,[2,3],[(30,34),(31,35)]),[0,0])
        # Exercise the scoring rule independently of adjacent-section suppression.
        song=dict(sections=parts,orders={mode:[2,3] for mode in orders},duration=60)
        labels=[dict(start=p['start'],label=p['label']) for p in parts]+[dict(start=60,label='end')]
        result=evaluate([(song,dict(labels=labels))])
        self.assertEqual(result['boundaryF1']['0.5'],1)
        self.assertEqual(result['chorus']['hitsAt1And3']['independent'],[0,1])
        self.assertIsNone(result['highlight']['hitsAt1And3'])
        labeled=evaluate([(song,dict(highlights=[[30,45]]))])
        self.assertEqual(labeled['highlight']['hitsAt1And3']['independent'],[1,1])


if __name__ == '__main__':
    torch.set_num_threads(2)
    unittest.main()
