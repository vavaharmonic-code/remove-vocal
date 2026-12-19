"""Configuration for the Remove Vocal FastAPI backend."""

from __future__ import annotations

import os
from pathlib import Path

BASE_DIR = Path(__file__).resolve().parent.parent


def _load_dotenv_file(env_path: Path) -> None:
    """Minimal .env loader (no extra dependency required)."""
    if not env_path.exists():
        return
    for raw_line in env_path.read_text(encoding="utf-8").splitlines():
        line = raw_line.strip()
        if not line or line.startswith("#") or "=" not in line:
            continue
        key, value = line.split("=", 1)
        key = key.strip()
        value = value.strip().strip('"').strip("'")
        if key and key not in os.environ:
            os.environ[key] = value


_load_dotenv_file(BASE_DIR / ".env")

DATA_DIR = BASE_DIR / "data"
MEDIA_DIR = BASE_DIR / "media"
SOURCE_DIR = MEDIA_DIR / "source"
STEMS_DIR = MEDIA_DIR / "stems"
OUTPUT_DIR = MEDIA_DIR / "output"
TMP_DIR = MEDIA_DIR / "tmp"
FRONTEND_DIR = BASE_DIR / "frontend"

SONGS_INDEX_PATH = DATA_DIR / "songs_index.json"
JOBS_STATE_PATH = DATA_DIR / "jobs_state.json"

for _dir in (DATA_DIR, MEDIA_DIR, SOURCE_DIR, STEMS_DIR, OUTPUT_DIR, TMP_DIR):
    _dir.mkdir(parents=True, exist_ok=True)

# Google Drive configuration (defaults to your shared folder; API key is optional)
GDRIVE_FOLDER_ID = os.getenv("GDRIVE_FOLDER_ID", "1PNxUwMSZXwWd3VyasayP0ckrcW8xp9mw").strip()
GDRIVE_API_KEY = os.getenv("GDRIVE_API_KEY", "").strip()
GDRIVE_CACHE_TTL_SECONDS = int(os.getenv("GDRIVE_CACHE_TTL_SECONDS", "300"))

# Demucs / FFmpeg configuration
DEMUCS_MODEL = os.getenv("DEMUCS_MODEL", "htdemucs").strip() or "htdemucs"
DEMUCS_SHIFTS = os.getenv("DEMUCS_SHIFTS", "0").strip() or "0"
MP3_BITRATE = os.getenv("MP3_BITRATE", "320k").strip() or "320k"

# Server configuration
HOST = os.getenv("HOST", "0.0.0.0").strip() or "0.0.0.0"
PORT = int(os.getenv("PORT", "8000"))

ALLOWED_AUDIO_EXTENSIONS = {".mp3", ".wav", ".m4a", ".flac", ".ogg", ".aac", ".wma", ".webm"}
