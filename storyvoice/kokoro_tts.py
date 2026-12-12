"""Read a passage on stdin and synthesize it with Kokoro.

Each sentence is synthesized on its own so a fixed silence (--pause) can be
put after it, matching what Piper's --sentence_silence does for the Piper
voices. kokoro-onnx splits long input into model-sized batches by itself.
"""

import argparse
import os
import re
import signal
import sys

# Sentence-ending punctuation (plus closing quotes/brackets) followed by
# whitespace, or a paragraph break.
SENTENCE_END = re.compile(
    r"(?<=[.!?…])\s+|(?<=[.!?…][\"'”’)\]])\s+|\n\s*\n"
)
SPEAKABLE = re.compile(r"\w")
# A piece ending in a title, "e.g."/"i.e." or a single initial ("J.") is not a
# sentence end, so it is joined to the next piece instead of getting a pause.
ABBREVIATION = re.compile(
    r"(?:\b(?:Mr|Mrs|Ms|Dr|Prof|St|Mt|Jr|Sr|vs|e\.g|i\.e)|(?<!\w)[A-Z])\.$"
)


def split_sentences(text):
    sentences = []
    for part in SENTENCE_END.split(text):
        part = part.strip()
        if not part:
            continue
        if sentences and ABBREVIATION.search(sentences[-1]):
            sentences[-1] += " " + part
        else:
            sentences.append(part)
    return [s for s in sentences if SPEAKABLE.search(s)]


def parse_args():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--model", required=True)
    parser.add_argument("--voices", required=True)
    parser.add_argument("--voice", required=True)
    parser.add_argument("--lang", required=True)
    parser.add_argument("--speed", type=float, required=True)
    parser.add_argument("--pause", type=float, required=True)
    parser.add_argument("--output", required=True, help="WAV path, or '-' for 24 kHz mono s16le on stdout")
    return parser.parse_args()


def fail(message):
    print(f"kokoro_tts: {message}", file=sys.stderr)
    sys.exit(1)


def main():
    args = parse_args()
    text = sys.stdin.buffer.read().decode("utf-8")
    sentences = split_sentences(text)
    if not sentences:
        fail("no speakable text in input")

    import numpy as np
    import onnxruntime as ort
    import soundfile as sf
    from kokoro_onnx import Kokoro

    # onnxruntime sizes its thread pool from the host's core count, not the
    # container's CPU quota. On a 2-CPU quota that oversubscribes and runs
    # about 6x slower, so match the quota via OMP_NUM_THREADS (docker-compose
    # sets it from SV_CPUS).
    options = ort.SessionOptions()
    options.intra_op_num_threads = max(1, int(float(os.environ.get("OMP_NUM_THREADS") or 2)))
    options.inter_op_num_threads = 1
    session = ort.InferenceSession(args.model, options, providers=["CPUExecutionProvider"])
    kokoro = Kokoro.from_session(session, args.voices)
    chunks = (
        kokoro.create(sentence, voice=args.voice, speed=args.speed, lang=args.lang)
        for sentence in sentences
    )

    if args.output == "-":
        sample_rate = 24000
        silence = bytes(2 * int(round(args.pause * sample_rate)))
        for samples, rate in chunks:
            if rate != sample_rate:
                fail(f"expected {sample_rate} Hz audio, got {rate} Hz")
            pcm = np.clip(np.rint(np.asarray(samples) * 32768), -32768, 32767)
            sys.stdout.buffer.write(pcm.astype("<i2").tobytes())
            sys.stdout.buffer.write(silence)
        return

    # Stream each sentence to disk as it is made, so memory holds one sentence
    # rather than the whole narration. Write beside the target and rename, so
    # a failure or SIGTERM never leaves a partial WAV at --output.
    temp_path = f"{args.output}.part"
    out = None
    try:
        for samples, sample_rate in chunks:
            if out is None:
                out = sf.SoundFile(
                    temp_path, "w", samplerate=sample_rate, channels=1,
                    subtype="PCM_16", format="WAV",
                )
                silence = np.zeros(int(round(args.pause * sample_rate)), dtype=np.float32)
            out.write(np.asarray(samples, dtype=np.float32))
            out.write(silence)
        out.close()
        os.replace(temp_path, args.output)
    finally:
        if out is not None and not out.closed:
            out.close()
        if os.path.exists(temp_path):
            os.remove(temp_path)


if __name__ == "__main__":
    # Turn SIGTERM into SystemExit so the cleanup above still runs.
    signal.signal(signal.SIGTERM, lambda *_: sys.exit(143))
    try:
        main()
    except Exception as error:  # noqa: BLE001 - report any failure briefly
        fail(f"{type(error).__name__}: {error}")
