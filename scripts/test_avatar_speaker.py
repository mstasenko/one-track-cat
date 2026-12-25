"""CPU-only speaker gate regression tests with no model downloads."""
from pathlib import Path
import sys
import unittest
from unittest.mock import patch

import numpy as np

sys.path.insert(0, str(Path(__file__).resolve().parent))
import avatar_speaker as speaker
from test_output import run_tests


class SpeakerTests(unittest.TestCase):
    def setUp(self):
        self.vad = np.ones(3000, np.float32)
        starts = np.arange(0, 3000, 100)
        self.spans = np.column_stack([starts, starts + 100, starts, starts + 100])
        self.main = np.arange(30) % 3 != 1
        self.vectors = np.eye(2)[self.main.astype(int)]
        self.level = np.where(self.main, -17., -30.)
        self.audio = np.concatenate([
            10 ** (db / 20) * np.sin(np.arange(16000) * 2 * np.pi * hz / 16000)
            for db, hz in zip(self.level, np.where(self.main, 270, 153))
        ]).astype(np.float32)

    def test_windows_cover_continuous_speech_once_and_respect_gaps(self):
        vad = np.r_[np.ones(520), np.zeros(18), np.ones(47)]
        spans = np.asarray(list(speaker.windows(vad)))
        owned = np.zeros(len(vad))
        for a, b, left, right in spans:
            self.assertTrue(a <= left < right <= b <= a + 145)
            owned[left:right] += 1
        np.testing.assert_array_equal(owned, vad)
        self.assertGreater(len(spans), 5)
        self.assertEqual(list(speaker.windows(np.zeros(100))), [])

    def test_short_silence_and_real_fbank(self):
        bank = speaker.mel_filters()
        window = np.hanning(400).astype('f') ** 0.85
        for x in (np.zeros(2560, 'f'), self.audio[:16000]):
            feats = speaker.fbank(x, bank, window)
            self.assertEqual(feats.shape, (1 + (len(x) - 400) // 160, 80))
            self.assertTrue(np.isfinite(feats).all())
        with patch.object(speaker, 'encode', side_effect=AssertionError):
            self.assertIsNone(speaker.track(self.audio, self.vad[:500], Path(__file__), None))
            self.assertIsNone(speaker.track(self.audio, self.vad, Path(__file__) / 'missing', None))

    def test_no_forced_split_or_invalid_evidence(self):
        for vectors in (np.ones_like(self.vectors), np.full_like(self.vectors, np.nan),
                        self.vectors + 3, np.sort(self.vectors, axis=0)):
            self.assertIsNone(speaker.split(vectors, self.spans, self.vad, self.level))
        self.assertIsNone(speaker.split(self.vectors, self.spans, self.vad, -self.level))
        self.assertIsNone(speaker.split(self.vectors, self.spans, self.vad, self.level * 0))
        order = np.argsort(self.main)
        self.assertIsNone(speaker.split(self.vectors[order], self.spans, self.vad, self.level[order]))

    def test_unvoiced_second_mode_cannot_suppress_whispers(self):
        rng = np.random.default_rng(42)
        self.audio.reshape(30, -1)[~self.main] = rng.normal(0, .02, (10, 16000))
        sims = speaker.split(self.vectors, self.spans, self.vad, self.level)
        with patch.object(speaker, "encode", return_value=self.vectors):
            self.assertFalse(speaker.distinct_voices(self.audio, self.spans, sims, None, None))

    def test_speed_equivalent_modes_veto_the_split(self):
        sims = speaker.split(self.vectors, self.spans, self.vad, self.level)
        with patch.object(speaker, "encode", return_value=self.vectors):
            self.assertFalse(speaker.distinct_voices(self.audio, self.spans, sims, None, None))
        a = np.tile([1., 0.], (16, 1))
        b = np.tile([0., 1.], (16, 1))
        with patch.object(speaker, "encode", side_effect=[a, a, b, b]):
            self.assertTrue(speaker.distinct_voices(self.audio, self.spans, sims, None, None))

    def test_track_gate_swaps_labels_and_softens_handoffs(self):
        for vec in (self.vectors, self.vectors[:, ::-1]):
            sims = speaker.split(vec, self.spans, self.vad, self.level)
            gate = speaker.speaker_gate(self.audio, self.vad, self.spans, sims)
            np.testing.assert_array_equal(gate[50::100], self.main)
            self.assertTrue(np.all(np.diff(gate[92:101]) < 0))
            self.assertTrue(np.all(np.diff(gate[199:208]) > 0))
            self.assertEqual(np.max(gate[100:200]), 0)

    def test_words_and_partial_emotion_frame(self):
        gate = np.r_[np.ones(100), np.zeros(100), np.ones(100)]
        words = [dict(start=a, end=b, text="SHIT") for a, b in
                 [(.3, .55), (.74, .96), (.85, 1.12), (1.1, 1.4), (2.5, 2.75)]]
        self.assertEqual(speaker.main_words(words, gate), [words[0], words[-1]])
        self.assertIs(speaker.main_words(words, None), words)
        pcm = np.ones(160 * 199 + 7, np.float32)
        speaker.mask_audio(pcm, gate[:200])
        self.assertTrue(np.all(pcm[:16000] == 1))
        self.assertTrue(np.all(pcm[16000:] == 0))

    def test_opener_priority_keeps_peer_level_opening_speaker_and_rejects_quiet_background(self):
        # 12/30 = 40% opener at -18 dB vs 18/30 = 60% later speaker at -17 dB -> opener wins.
        opener = np.zeros(30, dtype=bool)
        for idx in (0, 1, 2, 5, 6, 9, 10, 13, 14, 17, 21, 25):
            opener[idx] = True
        vecs = np.eye(2)[opener.astype(int)]
        levels = np.where(opener, -18.0, -17.0)
        sims = speaker.split(vecs, self.spans, self.vad, levels, prefer_opener=True)
        self.assertIsNotNone(sims)
        self.assertTrue(np.all(sims[opener, 0] > sims[opener, 1]))
        # Disabling opener priority falls back to the 1.2x dominance rule (-17 vs -18 fails 5 dB gap).
        self.assertIsNone(speaker.split(vecs, self.spans, self.vad, levels, prefer_opener=False))
        # Quiet distant opener (-30 dB vs -17 dB, 13 dB quieter) must not hijack the foreground speaker.
        quiet_levels = np.where(opener, -30.0, -17.0)
        sims_fg = speaker.split(vecs, self.spans, self.vad, quiet_levels, prefer_opener=True)
        self.assertIsNotNone(sims_fg)
        self.assertTrue(np.all(sims_fg[~opener, 0] > sims_fg[~opener, 1]))

    def test_encode_async_double_buffer_matches_sync_and_drains_on_cancel(self):
        import threading

        def fake_embed(batch):
            return np.stack([
                np.full(192, float(np.mean(row)), dtype=np.float32) + np.arange(192, dtype=np.float32) * 1e-4
                for row in batch
            ])

        spans = self.spans[:19]  # 2 full batches of 8 + 1 partial tail batch of 3.
        cancelled = threading.Event()
        sync_out = speaker.encode(self.audio, spans, lambda inputs: [fake_embed(inputs[0])], cancelled)

        class FakeReq:
            def __init__(self):
                self.pending = None
                self.submits = 0
                self.waits = 0

            def start_async(self, inputs):
                self.submits += 1
                self.pending = fake_embed(inputs[0].copy())

            def wait(self):
                self.waits += 1

            def get_output_tensor(self, _idx):
                return type("Tensor", (), {"data": self.pending})()

        req = FakeReq()
        fake_compiled = type("Compiled", (), {"create_infer_request": lambda _self: req})()
        async_out = speaker.encode(self.audio, spans, fake_compiled, cancelled, use_async=True)
        np.testing.assert_allclose(async_out, sync_out, atol=1e-6)
        self.assertEqual(req.submits, 3)
        self.assertEqual(req.waits, 3)

        # Cancellation after first async submit drains the in-flight request cleanly.
        cancel_event = threading.Event()

        class CancelReq:
            def __init__(self):
                self.waits = 0

            def start_async(self, _inputs):
                cancel_event.set()

            def wait(self):
                self.waits += 1

            def get_output_tensor(self, _idx):
                return type("Tensor", (), {"data": np.zeros((speaker.BATCH, 192), dtype=np.float32)})()

        creq = CancelReq()
        cancel_compiled = type("Compiled", (), {"create_infer_request": lambda _self: creq})()
        with self.assertRaises(InterruptedError):
            speaker.encode(self.audio, spans, cancel_compiled, cancel_event, use_async=True)
        self.assertEqual(creq.waits, 1)


if __name__ == '__main__':
    raise SystemExit(run_tests())
