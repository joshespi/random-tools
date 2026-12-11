import importlib.util
import io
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

spec = importlib.util.spec_from_file_location("kokoro_tts", SCRIPT)
kokoro_tts = importlib.util.module_from_spec(spec)
spec.loader.exec_module(kokoro_tts)

split = kokoro_tts.split_sentences


class SplitSentencesTest(unittest.TestCase):
    def test_splits_on_period(self):
        self.assertEqual(split("One two. Three four."), ["One two.", "Three four."])

    def test_splits_on_exclamation(self):
        self.assertEqual(split("Stop! Go now."), ["Stop!", "Go now."])

    def test_splits_on_question_mark(self):
        self.assertEqual(split("Why? Because."), ["Why?", "Because."])

    def test_splits_on_ellipsis_character(self):
        self.assertEqual(split("Well… maybe so."), ["Well…", "maybe so."])

    def test_splits_after_closing_double_quote(self):
        self.assertEqual(split('He said "go." Then left.'), ['He said "go."', "Then left."])

    def test_splits_after_closing_curly_quote(self):
        self.assertEqual(split("She said “go.” Then left."), ["She said “go.”", "Then left."])

    def test_splits_after_closing_single_quote(self):
        self.assertEqual(split("It was 'fine.' Then left."), ["It was 'fine.'", "Then left."])

    def test_splits_after_closing_curly_apostrophe(self):
        self.assertEqual(split("It was ‘fine.’ Then left."), ["It was ‘fine.’", "Then left."])

    def test_splits_after_closing_parenthesis(self):
        self.assertEqual(split("It ended (barely.) Then began."), ["It ended (barely.)", "Then began."])

    def test_splits_after_closing_bracket(self):
        self.assertEqual(split("It ended [barely!] Then began."), ["It ended [barely!]", "Then began."])

    def test_splits_on_blank_line_paragraph_break_without_punctuation(self):
        self.assertEqual(split("First paragraph\n\nSecond paragraph"), ["First paragraph", "Second paragraph"])

    def test_blank_line_with_whitespace_is_paragraph_break(self):
        self.assertEqual(split("First\n  \nSecond"), ["First", "Second"])

    def test_single_newline_is_not_a_split(self):
        self.assertEqual(split("First line\nsecond line"), ["First line\nsecond line"])

    def test_no_split_without_whitespace_after_punctuation(self):
        self.assertEqual(split("Version 3.14 is out."), ["Version 3.14 is out."])

    def test_does_not_split_after_mr(self):
        self.assertEqual(split("Mr. Smith left."), ["Mr. Smith left."])

    def test_does_not_split_after_mrs(self):
        self.assertEqual(split("Mrs. Smith left."), ["Mrs. Smith left."])

    def test_does_not_split_after_dr(self):
        self.assertEqual(split("Dr. Smith left."), ["Dr. Smith left."])

    def test_does_not_split_after_st(self):
        self.assertEqual(split("St. Louis is big."), ["St. Louis is big."])

    def test_does_not_split_after_eg(self):
        self.assertEqual(split("Use fruit, e.g. apples."), ["Use fruit, e.g. apples."])

    def test_does_not_split_after_ie(self):
        self.assertEqual(split("Use fruit, i.e. apples."), ["Use fruit, i.e. apples."])

    def test_does_not_split_after_single_initials(self):
        self.assertEqual(split("J. R. R. Tolkien wrote it."), ["J. R. R. Tolkien wrote it."])

    def test_splits_after_normal_word_ending_in_abbreviation_letters(self):
        self.assertEqual(split("It was a bad Cadr. Next one."), ["It was a bad Cadr.", "Next one."])

    def test_splits_after_normal_word(self):
        self.assertEqual(split("He left. She stayed."), ["He left.", "She stayed."])

    def test_splits_after_abbreviation_then_normal_sentence_end(self):
        self.assertEqual(split("Dr. Smith left. She stayed."), ["Dr. Smith left.", "She stayed."])

    def test_drops_ellipsis_only_piece(self):
        self.assertEqual(split("Hello there. ... Next one."), ["Hello there.", "Next one."])

    def test_drops_dash_only_piece(self):
        self.assertEqual(split("Hello there.\n\n—\n\nNext one."), ["Hello there.", "Next one."])

    def test_input_with_no_word_characters_gives_no_sentences(self):
        self.assertEqual(split("... — !!!"), [])

    def test_empty_input_gives_no_sentences(self):
        self.assertEqual(split(""), [])

    def test_whitespace_only_input_gives_no_sentences(self):
        self.assertEqual(split(" \n\n \t "), [])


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

    def run_script(self, text):
        argv = [
            "kokoro_tts.py", "--model", "dummy.onnx", "--voices", "dummy.bin",
            "--voice", "af_test", "--lang", "en-us", "--speed", "1.0",
            "--pause", str(self.PAUSE), "--output", self.output,
        ]
        stdin = types.SimpleNamespace(buffer=io.BytesIO(text.encode("utf-8")))
        stderr = io.StringIO()
        with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdin", stdin), \
                redirect_stderr(stderr):
            with self.assertRaises(SystemExit) as raised:
                runpy.run_path(str(SCRIPT), run_name="__main__")
        return raised.exception.code, stderr.getvalue()

    def run_script_to_completion(self, text):
        argv = [
            "kokoro_tts.py", "--model", "dummy.onnx", "--voices", "dummy.bin",
            "--voice", "af_test", "--lang", "en-us", "--speed", "1.0",
            "--pause", str(self.PAUSE), "--output", self.output,
        ]
        stdin = types.SimpleNamespace(buffer=io.BytesIO(text.encode("utf-8")))
        with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdin", stdin):
            runpy.run_path(str(SCRIPT), run_name="__main__")

    def run_script_raw(self, text):
        argv = [
            "kokoro_tts.py", "--model", "dummy.onnx", "--voices", "dummy.bin",
            "--voice", "af_test", "--lang", "en-us", "--speed", "1.0",
            "--pause", str(self.PAUSE), "--output", "-",
        ]
        stdin = types.SimpleNamespace(buffer=io.BytesIO(text.encode("utf-8")))
        stdout = types.SimpleNamespace(buffer=io.BytesIO())
        stderr = io.StringIO()
        code = 0
        with mock.patch.object(sys, "argv", argv), mock.patch.object(sys, "stdin", stdin), \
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
