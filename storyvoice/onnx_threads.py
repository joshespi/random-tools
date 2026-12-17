"""onnxruntime session options sized to the container's CPU quota.

Shared by kokoro_tts.py and piper_worker.py so both engines size their
thread pools the same way.
"""

import os


def intra_op_threads(environ):
    # onnxruntime sizes its thread pool from the host's core count, not the
    # container's CPU quota. On a 2-CPU quota that oversubscribes and runs
    # about 6x slower, so match the quota: docker-compose passes its cpus limit
    # as SV_CPUS (may be fractional, rounded down here); else OMP_NUM_THREADS.
    cpus = environ.get("SV_CPUS") or environ.get("OMP_NUM_THREADS") or 2
    return max(1, int(float(cpus)))


def session_options(environ=None):
    import onnxruntime

    options = onnxruntime.SessionOptions()
    options.intra_op_num_threads = intra_op_threads(os.environ if environ is None else environ)
    options.inter_op_num_threads = 1
    return options
