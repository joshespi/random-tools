import importlib.util
import io
import json
import struct
import unittest
from contextlib import redirect_stderr
from pathlib import Path
from types import SimpleNamespace

SCRIPT = Path(__file__).resolve().parent.parent / "piper_worker.py"

spec = importlib.util.spec_from_file_location("piper_worker", SCRIPT)
piper_worker = importlib.util.module_from_spec(spec)
spec.loader.exec_module(piper_worker)


class FakeVoice:
    """Each sentence (split on ". ") becomes one chunk of b"<sentence>"."""

    def __init__(self, sample_rate=10):
        self.config = SimpleNamespace(sample_rate=sample_rate)
        self.calls = []

    def synthesize(self, text, syn_config):
        self.calls.append((text, syn_config))
        if "BOOM" in text:
            raise RuntimeError("engine broke")
        for sentence in text.split(". "):
            yield SimpleNamespace(audio_int16_bytes=sentence.encode())


def frames(data):
    """Splits worker output into a list of bodies, with "END"/"FAILED" markers."""
    out = []
    while data:
        (size,) = struct.unpack(">I", data[:4])
        data = data[4:]
        if size == 0:
            out.append("END")
        elif size == 0xFFFFFFFF:
            out.append("FAILED")
        else:
            out.append(data[:size])
            data = data[size:]
    return out


def serve(requests, voice=None, models=()):
    voice = voice or FakeVoice()
    loaded = []
    out = io.BytesIO()

    def load(model):
        loaded.append(model)
        return voice

    lines = [json.dumps(r).encode() + b"\n" if isinstance(r, dict) else r for r in requests]
    with redirect_stderr(io.StringIO()) as err:
        piper_worker.serve(list(models), iter(lines), out, load, lambda scale: ("config", scale))
    return frames(out.getvalue()), loaded, err.getvalue()


def job(text, **extra):
    return {"model": "a.onnx", "length_scale": 0.8, "sentence_silence": 0.3, "text": text, **extra}


class LinesTest(unittest.TestCase):
    def test_matches_piper_reading_stdin(self):
        self.assertEqual(
            list(piper_worker.lines(" One.\r\n\r\nTwo. \rThree\n\n")),
            ["One.", "Two.", "Three"],
        )


class ServeTest(unittest.TestCase):
    def test_silence_goes_between_sentences_of_a_line_only(self):
        # 10 Hz * 0.3 s = 3 samples = 6 bytes.
        out, _, _ = serve([job("A. B\nC")])
        self.assertEqual(out, [b"A", bytes(6), b"B", b"C", "END"])

    def test_passes_length_scale_and_loads_each_model_once(self):
        voice = FakeVoice()
        out, loaded, _ = serve([job("A"), job("B"), job("C", model="b.onnx")], voice, models=["a.onnx"])
        self.assertEqual(out, [b"A", "END", b"B", "END", b"C", "END"])
        self.assertEqual(loaded, ["a.onnx", "b.onnx"])
        self.assertEqual(voice.calls[0], ("A", ("config", 0.8)))

    def test_odd_silence_still_whole_samples(self):
        out, _, _ = serve([job("A. B", sentence_silence=0.25)])
        self.assertEqual(out[1], bytes(4))  # int(10 * 0.25) = 2 samples

    def test_failure_sends_failed_frame_and_keeps_serving(self):
        out, _, err = serve([job("BOOM"), b"not json\n", job("fine")])
        self.assertEqual(out, ["FAILED", "FAILED", b"fine", "END"])
        self.assertIn("RuntimeError: engine broke", err)

    def test_blank_request_lines_are_skipped(self):
        out, _, _ = serve([b"\n", job("A")])
        self.assertEqual(out, [b"A", "END"])


if __name__ == "__main__":
    unittest.main()
