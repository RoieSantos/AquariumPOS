#!/usr/bin/env bash
# One-time setup for a fresh Linux session (Claude scheduled run or a GitHub runner):
# Python packages, the Anton caption font, and the free Kokoro voice model (fallback voices).
set -e
cd "$(dirname "$0")"
command -v ffmpeg >/dev/null || (sudo apt-get update -qq && sudo apt-get install -y -qq ffmpeg) || apt-get install -y -qq ffmpeg
python3 -c "import cairo" 2>/dev/null || (sudo apt-get install -y -qq libcairo2-dev pkg-config python3-dev || apt-get install -y -qq libcairo2-dev pkg-config python3-dev)
pip install -q pycairo numpy soundfile pillow opencv-python-headless kokoro-onnx 2>/dev/null \
  || pip install -q --break-system-packages pycairo numpy soundfile pillow opencv-python-headless kokoro-onnx
mkdir -p ~/.fonts && cp fonts/Anton-Regular.ttf ~/.fonts/ && fc-cache -f >/dev/null 2>&1 || true
mkdir -p .models
for f in kokoro-v1.0.onnx voices-v1.0.bin; do
  [ -s ".models/$f" ] || curl -sSL -o ".models/$f" "https://github.com/thewh1teagle/kokoro-onnx/releases/download/model-files-v1.0/$f"
done
echo "Reel studio ready."
