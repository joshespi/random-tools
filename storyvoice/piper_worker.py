"""Keep Piper voices loaded and narrate one job at a time for server.mjs.

Usage: piper_worker.py MODEL.onnx [MODEL.onnx ...]

The models named on the command line are loaded at start, so a job does not
pay the ~1 s model load that `python -m piper` pays every time.

Protocol. Each job is one JSON line on stdin:

    {"model": "/path/voice.onnx", "length_scale": 0.8,
     "sentence_silence": 0.3, "text": "..."}

and its reply on stdout is a run of frames, each a 4-byte big-endian length
then that many bytes of raw s16le mono PCM at the voice's sample rate. A
zero-length frame ends the job; a length of 0xFFFFFFFF (no body) means the
job failed, and the worker is ready for the next one. stdout carries frames
only; logs go to stderr. EOF on stdin exits.

Audio matches `python -m piper --output-raw --length_scale L
--sentence_silence S` given the same text on stdin: one input line at a
time, with the silence between the sentences of a line (not after a line).
"""

import json
import struct
import sys

END = struct.pack(">I", 0)
FAILED = struct.pack(">I", 0xFFFFFFFF)


def lines(text):
    # The lines `for line in sys.stdin` gives piper (universal newlines),
    # stripped, blank ones skipped.
    for line in text.replace("\r\n", "\n").replace("\r", "\n").split("\n"):
        line = line.strip()
        if line:
            yield line


def write_frame(out, data):
    if data:
        out.write(struct.pack(">I", len(data)))
        out.write(data)


def narrate(voice, text, syn_config, sentence_silence, out):
    # Whole samples first, then 2 bytes each, as piper does: an odd byte
    # count would misalign every later sample.
    silence = bytes(int(voice.config.sample_rate * sentence_silence) * 2)
    for line in lines(text):
        for i, chunk in enumerate(voice.synthesize(line, syn_config)):
            if i > 0:
                write_frame(out, silence)
            write_frame(out, chunk.audio_int16_bytes)
            out.flush()


def load_voice(model):
    # What PiperVoice.load (piper-tts 1.8.0) does with its defaults, but with
    # sized thread pools: load always builds a fresh, default SessionOptions().
    from pathlib import Path

    import onnxruntime
    from piper import PiperVoice
    from piper.config import PiperConfig

    from onnx_threads import session_options

    with open(f"{model}.json", "r", encoding="utf-8") as config_file:
        config = PiperConfig.from_dict(json.load(config_file))
    session = onnxruntime.InferenceSession(
        str(model), sess_options=session_options(), providers=["CPUExecutionProvider"]
    )
    return PiperVoice(config=config, session=session, download_dir=Path.cwd())


def log(message):
    print(f"piper_worker: {message}", file=sys.stderr, flush=True)


def serve(models, requests, out, load, make_config):
    voices = {}

    def voice_for(model):
        if model not in voices:
            voices[model] = load(model)
        return voices[model]

    for model in models:
        voice_for(model)

    for raw in requests:
        if not raw.strip():
            continue
        try:
            job = json.loads(raw)
            voice = voice_for(job["model"])
            config = make_config(float(job["length_scale"]))
            narrate(voice, job["text"], config, float(job["sentence_silence"]), out)
            out.write(END)
        except Exception as error:  # noqa: BLE001 - report any failure briefly
            log(f"{type(error).__name__}: {error}")
            out.write(FAILED)
        out.flush()


def main():
    # Keep stdout for frames only: any stray print from a library goes to stderr.
    out = sys.stdout.buffer
    sys.stdout = sys.stderr

    from piper import SynthesisConfig

    serve(
        sys.argv[1:],
        iter(sys.stdin.buffer.readline, b""),
        out,
        load_voice,
        lambda length_scale: SynthesisConfig(length_scale=length_scale),
    )


if __name__ == "__main__":
    try:
        main()
    except Exception as error:  # noqa: BLE001 - report any failure briefly
        log(f"{type(error).__name__}: {error}")
        sys.exit(1)
