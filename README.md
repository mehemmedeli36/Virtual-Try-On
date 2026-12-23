# MongoDB connection. Leave empty to keep everything in memory (lost on restart).
MONGODB_URI=mongodb://localhost:27017/tryon-lab

# Hugging Face token (https://huggingface.co/settings/tokens, type "Read").
# Optional: the free models work without it, but a token gives a bigger free GPU quota.
HF_TOKEN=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

# Turn the free Hugging Face models on/off.
ENABLE_HF_SPACES=true

# Google Gemini API key for outfit mode (/outfit). Free at https://aistudio.google.com → Get API key.
# Recognition and advice work on the free tier; generating the dressed image needs billing on the key's project.
GEMINI_API_KEY=AQ.Ab8RN6KKiy5yPKvsNMyg2ELVARHp2Hmnho1qkDotmhHOMVSdIg
# Optional model overrides.
GEMINI_TEXT_MODEL=gemini-3.5-flash-lite
GEMINI_IMAGE_MODEL=gemini-3.1-flash-image
# Who dresses the person in outfit mode:
#   auto       = Gemini image model, and if it fails (e.g. no billing) the free Qwen-Image-Edit on Hugging Face
#   gemini     = only Gemini (paid)
#   free       = only Qwen-Image-Edit (free, slower, HF_TOKEN recommended)
#   free-first = Qwen first, Gemini as fallback
OUTFIT_DRESSER=free

# fal.ai API key (https://fal.ai/dashboard/keys). Leave empty to skip the paid fal.ai models.
FAL_KEY=

# Where uploaded and generated images are stored on disk.
UPLOAD_DIR=./uploads

# Mock provider: fake processing time in ms (makes the UI feel real).
MOCK_DELAY_MS=1500

# Max time to wait for one try-on before marking it failed (ms). Free HF spaces can queue for minutes.
TRYON_TIMEOUT_MS=300000
