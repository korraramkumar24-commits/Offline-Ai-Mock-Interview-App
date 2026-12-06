#!/usr/bin/env bash
set -euo pipefail

readonly SHERPA_COMMIT="38016c6e0622e90bf417c35e8b47e0eb805af417"
readonly SHERPA_VERSION="2.0.3"
readonly EMSCRIPTEN_VERSION="4.0.23"
readonly SHERPA_SOURCE="${1:?Usage: build-sherpa-wasm.sh <sherpa-onnx-checkout>}"
readonly ACTUAL_COMMIT="$(git -C "$SHERPA_SOURCE" rev-parse HEAD)"
readonly STAGE="$(mktemp -d)"
trap 'rm -rf "$STAGE"' EXIT

if [[ "$ACTUAL_COMMIT" != "$SHERPA_COMMIT" ]]; then
  echo "Expected sherpa-onnx $SHERPA_VERSION at $SHERPA_COMMIT; found $ACTUAL_COMMIT" >&2
  exit 1
fi

if ! command -v emcc >/dev/null 2>&1; then
  echo "Emscripten $EMSCRIPTEN_VERSION is required to build the pinned WASM runtime." >&2
  exit 1
fi
EMCC_VERSION="$(emcc --version)"
if [[ "$EMCC_VERSION" != *"$EMSCRIPTEN_VERSION"* ]]; then
  echo "Emscripten $EMSCRIPTEN_VERSION is required; found: $EMCC_VERSION" >&2
  exit 1
fi

git -C "$SHERPA_SOURCE" archive --format=tar "$SHERPA_COMMIT" \
  | tar -xf - -C "$STAGE"
rm -rf "$STAGE/wasm/vad-asr/assets" "$STAGE/wasm/tts/assets"
mkdir -p "$STAGE/wasm/vad-asr/assets" "$STAGE/wasm/tts/assets"
printf '\n' > "$STAGE/wasm/vad-asr/assets/tokens.txt"
printf '\n' > "$STAGE/wasm/vad-asr/assets/silero_vad.onnx"
printf '\n' > "$STAGE/wasm/tts/assets/tokens.txt"
printf '\n' > "$STAGE/wasm/tts/assets/model.onnx"
printf '\n' > "$STAGE/wasm/tts/assets/lexicon-en-us.txt"

(
  cd "$STAGE"
  ./build-wasm-simd-vad-asr.sh
  ./build-wasm-simd-tts.sh
)

ASR_OUTPUT="$STAGE/build-wasm-simd-vad-asr/install/bin/wasm/vad-asr"
TTS_OUTPUT="$STAGE/build-wasm-simd-tts/install/bin/wasm/tts"
ASR_DESTINATION="public/wasm/sherpa-onnx/vad-asr"
TTS_DESTINATION="public/wasm/sherpa-onnx/tts"
mkdir -p "$ASR_DESTINATION" "$TTS_DESTINATION"

cp "$ASR_OUTPUT/sherpa-onnx-asr.js" \
  "$ASR_OUTPUT/sherpa-onnx-vad.js" \
  "$ASR_OUTPUT/sherpa-onnx-wasm-main-vad-asr.js" \
  "$ASR_OUTPUT/sherpa-onnx-wasm-main-vad-asr.wasm" \
  "$ASR_OUTPUT/sherpa-onnx-wasm-main-vad-asr.data" \
  "$ASR_DESTINATION/"
cp "$TTS_OUTPUT/sherpa-onnx-tts.js" \
  "$TTS_OUTPUT/sherpa-onnx-wasm-main-tts.js" \
  "$TTS_OUTPUT/sherpa-onnx-wasm-main-tts.wasm" \
  "$TTS_OUTPUT/sherpa-onnx-wasm-main-tts.data" \
  "$TTS_DESTINATION/"

echo "Installed sherpa-onnx $SHERPA_VERSION WASM files into public/wasm/sherpa-onnx."
