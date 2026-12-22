import importlib.util
import io
import json
import os
import runpy
import signal
import sys
import tempfile
import types
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from unittest import mock

try:
    import numpy as np
    import soundfile as sf
except ImportError:
    np = sf = None

SCRIPT = Path(__file__).resolve().parent.parent / "kokoro_tts.py"
# The script imports onnx_threads from its own folder.
sys.path.insert(0, str(SCRIPT.parent))

spec = importlib.util.spec_from_file_location("kokoro_tts", SCRIPT)
kokoro_tts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kokoro_tts)

split = kokoro_tts.split_sentences


# Shared with tests/js/readaloud-core.test.js: both splitters must give the same sentence texts.
# Found next to this file, since CI mounts only the test folder into the image.
CASES = Path(__file__).resolve().parent / "sentence-cases.json"


class SplitSentencesTest(unittest.TestCase):
    def test_matches_the_cases_shared_with_split_sentences_js(self):
        cases = json.loads(CASES.read_text(encoding="utf-8"))
        self.assertTrue(cases)
        for case in cases:
            with self.subTest(case["name"]):
                self.assertEqual(split(case["input"]), case["expected"])


@unittest.skipUnless(np is not None and sf is not None, "numpy and soundfile are required")
class MainTest(unittest.TestCase):
    SAMPLE_RATE = 24000
    PAUSE = 0.25

    def setUp(self):
        self.tmp = tempfile.TemporaryDirectory()
        self.addCleanup(self.tmp.cleanup)
        self.output = os.path.join(self.tmp.name, "out.wav")
        self.created = []
        self.fail_on_call = None

        test = self

        class FakeKokoro:
            @classmethod
            def from_session(cls, session, voices):
                return cls()

            def create(self, text, voice, speed, lang):
                test.created.append(text)
                if test.fail_on_call == len(test.created):
                    raise RuntimeError("engine blew up")
                return np.full(len(text) * 10, 0.1, dtype=np.float32), test.SAMPLE_RATE

        class FakeOrt:
            class SessionOptions:
                pass

            @staticmethod
            def InferenceSession(model, options, providers):
                return object()

        fake_modules = {
            "kokoro_onnx": types.SimpleNamespace(Kokoro=FakeKokoro),
            "onnxruntime": FakeOrt,
        }
        patcher = mock.patch.dict(sys.modules, fake_modules)
        patcher.start()
        self.addCleanup(patcher.stop)

        previous_handler = signal.getsignal(signal.SIGTERM)
        self.addCleanup(signal.signal, signal.SIGTERM, previous_handler)

    def patch_script_inputs(self, text, output):
        argv = [
            "kokoro_tts.py", "--model", "dummy.onnx", "--voices", "dummy.bin",
            "--voice", "af_test", "--lang", "en-us", "--speed", "1.0",
            "--pause", str(self.PAUSE), "--output", output,
        ]
        stdin = types.SimpleNamespace(buffer=io.BytesIO(text.encode("utf-8")))
        return mock.patch.multiple(sys, argv=argv, stdin=stdin)

    def run_script(self, text):
        stderr = io.StringIO()
        with self.patch_script_inputs(text, self.output), redirect_stderr(stderr):
            with self.assertRaises(SystemExit) as raised:
                runpy.run_path(str(SCRIPT), run_name="__main__")
        return raised.exception.code, stderr.getvalue()

    def run_script_to_completion(self, text):
        with self.patch_script_inputs(text, self.output):
            runpy.run_path(str(SCRIPT), run_name="__main__")

    def run_script_raw(self, text):
        stdout = types.SimpleNamespace(buffer=io.BytesIO())
        stderr = io.StringIO()
        code = 0
        with self.patch_script_inputs(text, "-"), \
                mock.patch.object(sys, "stdout", stdout), redirect_stderr(stderr):
            try:
                runpy.run_path(str(SCRIPT), run_name="__main__")
            except SystemExit as raised:
                code = raised.code
        return code, stdout.buffer.getvalue(), stderr.getvalue()

    def test_raw_mode_writes_s16le_samples_plus_one_pause_per_sentence_to_stdout(self):
        code, pcm, stderr = self.run_script_raw("Hello there. Second one. Third.")
        self.assertEqual(code, 0)
        self.assertEqual(stderr, "")
        pause_samples = int(round(self.PAUSE * self.SAMPLE_RATE))
        expected = sum(len(s) * 10 for s in self.created) + pause_samples * len(self.created)
        self.assertEqual(len(pcm), expected * 2)
        samples = np.frombuffer(pcm, dtype="<i2")
        first = len(self.created[0]) * 10
        self.assertTrue((samples[:first] == 3276).all())
        self.assertTrue((samples[first:first + pause_samples] == 0).all())

    def test_raw_mode_matches_wav_mode_samples(self):
        self.run_script_to_completion("Hello there. Second one.")
        wav_samples, _ = sf.read(self.output, dtype="int16")
        self.created.clear()
        _, pcm, _ = self.run_script_raw("Hello there. Second one.")
        np.testing.assert_array_equal(np.frombuffer(pcm, dtype="<i2"), wav_samples)

    def test_to_pcm16_matches_soundfile_pcm16_including_clipping(self):
        samples = np.array([0.1, 0.5, -0.5, 1.0, -1.0, 1.5, -1.5, 2e-5, -2e-5, 0.0], dtype=np.float32)
        buffer = io.BytesIO()
        sf.write(buffer, samples, self.SAMPLE_RATE, subtype="PCM_16", format="WAV")
        buffer.seek(0)
        expected, _ = sf.read(buffer, dtype="int16")
        np.testing.assert_array_equal(np.frombuffer(kokoro_tts.to_pcm16(samples), dtype="<i2"), expected)

    def test_raw_mode_writes_no_wav_file(self):
        self.run_script_raw("Hello there.")
        self.assertEqual(os.listdir(self.tmp.name), [])

    def test_raw_mode_engine_failure_exits_1_with_prefixed_stderr_and_nothing_else_on_stdout(self):
        self.fail_on_call = 2
        code, pcm, stderr = self.run_script_raw("Hello there. Second one. Third.")
        self.assertEqual(code, 1)
        self.assertTrue(stderr.startswith("kokoro_tts:"), stderr)
        pause_samples = int(round(self.PAUSE * self.SAMPLE_RATE))
        self.assertEqual(len(pcm), (len(self.created[0]) * 10 + pause_samples) * 2)

    def test_raw_mode_empty_input_exits_1_with_no_stdout(self):
        code, pcm, stderr = self.run_script_raw("  \n ")
        self.assertEqual(code, 1)
        self.assertIn("no speakable text in input", stderr)
        self.assertEqual(pcm, b"")

    def test_writes_mono_pcm16_wav_at_engine_sample_rate(self):
        self.run_script_to_completion("Hello there. Second one.")
        info = sf.info(self.output)
        self.assertEqual(info.channels, 1)
        self.assertEqual(info.subtype, "PCM_16")
        self.assertEqual(info.samplerate, self.SAMPLE_RATE)

    def test_length_is_sentence_samples_plus_one_pause_per_sentence(self):
        self.run_script_to_completion("Hello there. Second one. Third.")
        pause_samples = int(round(self.PAUSE * self.SAMPLE_RATE))
        expected = sum(len(s) * 10 for s in self.created) + pause_samples * len(self.created)
        self.assertEqual(len(self.created), 3)
        self.assertEqual(sf.info(self.output).frames, expected)

    def test_leaves_no_part_file_after_success(self):
        self.run_script_to_completion("Hello there. Second one.")
        self.assertTrue(os.path.exists(self.output))
        self.assertFalse(os.path.exists(self.output + ".part"))

    def test_empty_input_exits_1_with_no_speakable_text_message(self):
        code, stderr = self.run_script("  \n ")
        self.assertEqual(code, 1)
        self.assertIn("no speakable text in input", stderr)
        self.assertFalse(os.path.exists(self.output))

    def test_engine_failure_on_second_sentence_exits_1_with_prefixed_stderr(self):
        self.fail_on_call = 2
        code, stderr = self.run_script("Hello there. Second one. Third.")
        self.assertEqual(code, 1)
        self.assertTrue(stderr.startswith("kokoro_tts:"), stderr)
        self.assertEqual(len(self.created), 2)

    def test_engine_failure_leaves_neither_output_nor_part_file(self):
        self.fail_on_call = 2
        self.run_script("Hello there. Second one. Third.")
        self.assertFalse(os.path.exists(self.output))
        self.assertFalse(os.path.exists(self.output + ".part"))


if __name__ == "__main__":
    unittest.main()
