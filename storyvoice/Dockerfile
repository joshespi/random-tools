# syntax=docker/dockerfile:1
FROM node:22-bookworm-slim

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=43188 \
    PYTHON_BIN=/opt/tts/bin/python \
    PYTHONUNBUFFERED=1 \
    PYTHONIOENCODING=utf-8 \
    OMP_NUM_THREADS=2 \
    SV_PIPER_WORKER=1

# piper_worker.py mirrors piper-tts 1.8.0 internals (PiperVoice.load, the
# CLI's line splitting and sentence silence): recheck it when bumping the pin.
RUN apt-get update \
    && apt-get install -y --no-install-recommends python3 python3-venv ffmpeg ca-certificates \
    && python3 -m venv /opt/tts \
    && /opt/tts/bin/pip install --no-cache-dir piper-tts==1.8.0 kokoro-onnx==0.6.1 soundfile==0.14.0 \
    && /opt/tts/bin/python -m piper --help > /dev/null \
    && /opt/tts/bin/python -c "import kokoro_onnx, soundfile; from piper import PiperVoice, SynthesisConfig" \
    && ffmpeg -version > /dev/null \
    && rm -rf /var/lib/apt/lists/*

WORKDIR /app

# Piper voices, pinned by checksum (rhasspy/piper-voices v1.0.0).
ADD --chown=node:node --checksum=sha256:5efe09e69902187827af646e1a6e9d269dee769f9877d17b16b1b46eeaaf019f \
    https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx /app/voices/
ADD --chown=node:node --checksum=sha256:efe19c417bed055f2d69908248c6ba650fa135bc868b0e6abb3da181dab690a0 \
    https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_US/lessac/medium/en_US-lessac-medium.onnx.json /app/voices/
ADD --chown=node:node --checksum=sha256:a1f60584620a2bed203de823d08f5abb336fb15f3d6f33f8c341e3e2cabf5dde \
    https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/low/en_GB-alan-low.onnx /app/voices/
ADD --chown=node:node --checksum=sha256:c8164cc04b6ce102c651ce4a1e788e8429fa638501fca0723860718d4b44637e \
    https://huggingface.co/rhasspy/piper-voices/resolve/v1.0.0/en/en_GB/alan/low/en_GB-alan-low.onnx.json /app/voices/
# Kokoro model and voices, pinned by checksum (thewh1teagle/kokoro-onnx model-files-v1.1).
ADD --chown=node:node --checksum=sha256:beb0d1848dee9a49da392cc3df26958d46cfa35d321edf434f52949153f0df3a \
    https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/kokoro-v1.0.onnx /app/voices/
ADD --chown=node:node --checksum=sha256:bca610b8308e8d99f32e6fe4197e7ec01679264efed0cac9140fe9c29f1fbf7d \
    https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.1/voices-v1.0.bin /app/voices/
# Voice licence attribution.
COPY --chown=node:node voices/alan-MODEL_CARD.md voices/lessac-MODEL_CARD.md voices/kokoro-MODEL_CARD.md /app/voices/

COPY --chown=node:node server.mjs kokoro_tts.py piper_worker.py onnx_threads.py ./
RUN mkdir -p /app/audio && chown node:node /app/audio
USER node
EXPOSE 43188
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
    CMD node -e "fetch('http://127.0.0.1:43188/api/status').then(async r=>{const s=await r.json();process.exit(r.ok&&s.voices.length?0:1)}).catch(()=>process.exit(1))"
CMD ["node", "server.mjs"]
