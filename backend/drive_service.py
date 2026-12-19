"""Google Drive folder API integration + static songs_index.json fallback."""

from __future__ import annotations

import json
import logging
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable

import requests

from .config import (
    ALLOWED_AUDIO_EXTENSIONS,
    GDRIVE_API_KEY,
    GDRIVE_CACHE_TTL_SECONDS,
    GDRIVE_FOLDER_ID,
    SONGS_INDEX_PATH,
    SOURCE_DIR,
)

logger = logging.getLogger(__name__)

_cache_lock = threading.Lock()
_cached_songs: list[dict[str, Any]] = []
_cached_at: float = 0.0

_ART_PALETTES = [
    ("#6B2D26", "#D4886A"),
    ("#9B3A1E", "#E8B06E"),
    ("#1E3A5F", "#8DB4D9"),
    ("#1B4965", "#62B6CB"),
    ("#161925", "#C84B31"),
    ("#1E5F74", "#4FBDBA"),
    ("#5C2E7E", "#B174D8"),
    ("#264653", "#2A9D8F"),
]


def sanitize_id(raw: str) -> str:
    """Restrict IDs to safe filesystem characters."""
    cleaned = re.sub(r"[^a-zA-Z0-9_-]+", "-", str(raw).strip()).strip("-_")
    return cleaned or "song"


def safe_download_filename(title: str, suffix: str = "Karaoke 320kbps") -> str:
    """Create a clean cross-platform MP3 filename preserving readable text."""
    base = re.sub(r"\.(mp3|wav|m4a|flac|ogg|aac)$", "", title, flags=re.IGNORECASE).strip()
    base = re.sub(r'[<>:"/\\|?*\x00-\x1f]+', "", base).strip()
    if not base:
        base = "track"
    return f"{base} ({suffix}).mp3"


def make_display_title(title: str) -> str:
    """Short player title like 'Vaseegara (Karaoke Version)'."""
    base = re.sub(r"\.(mp3|wav|m4a|flac|ogg|aac)$", "", title, flags=re.IGNORECASE).strip()
    if " - " in base:
        song_part = base.split(" - ", 1)[0].strip()
        if song_part:
            return song_part
    return base


def _format_size_mb(size_bytes: int | str | None) -> str:
    if not size_bytes:
        return ""
    try:
        val = int(size_bytes)
        if val <= 0:
            return ""
        return f"{val / (1024 * 1024):.1f} MB"
    except Exception:
        return ""


def _load_static_index() -> list[dict[str, Any]]:
    if not SONGS_INDEX_PATH.exists():
        return []
    try:
        raw = json.loads(SONGS_INDEX_PATH.read_text(encoding="utf-8-sig"))
        if isinstance(raw, dict):
            items = raw.get("songs", [])
        elif isinstance(raw, list):
            items = raw
        else:
            items = []
        songs: list[dict[str, Any]] = []
        for idx, item in enumerate(items):
            if not isinstance(item, dict):
                continue
            title = str(item.get("title", "")).strip()
            if not title:
                continue
            song_id = sanitize_id(item.get("id") or item.get("drive_file_id") or title)
            pal = _ART_PALETTES[idx % len(_ART_PALETTES)]
            songs.append(
                {
                    "id": song_id,
                    "title": title,
                    "display_title": str(item.get("display_title") or make_display_title(title)),
                    "folder": str(item.get("folder", "")).strip(),
                    "duration": str(item.get("duration", "")).strip(),
                    "size_mb": str(item.get("size_mb", "")).strip(),
                    "drive_file_id": str(item.get("drive_file_id", "")).strip(),
                    "download_url": str(item.get("download_url", "")).strip(),
                    "local_file": str(item.get("local_file", "")).strip(),
                    "art_color_a": str(item.get("art_color_a") or pal[0]),
                    "art_color_b": str(item.get("art_color_b") or pal[1]),
                    "art_label": str(item.get("art_label") or make_display_title(title)),
                    "thumbnail_url": str(item.get("thumbnail_url", "")).strip(),
                    "source": "index",
                }
            )
        return songs
    except Exception as exc:
        logger.warning("Failed to read songs_index.json: %s", exc)
        return []


def _fetch_google_drive_folder() -> list[dict[str, Any]]:
    """Recursively fetch audio files from a Google Drive folder using Drive API v3."""
    if not GDRIVE_FOLDER_ID or not GDRIVE_API_KEY:
        return []

    url = "https://www.googleapis.com/drive/v3/files"
    songs: list[dict[str, Any]] = []
    idx = 0
    queue: list[tuple[str, str]] = [(GDRIVE_FOLDER_ID, "")]
    visited: set[str] = set()

    while queue:
        folder_id, folder_label = queue.pop(0)
        if folder_id in visited:
            continue
        visited.add(folder_id)

        query = f"'{folder_id}' in parents and trashed = false"
        params: dict[str, Any] = {
            "q": query,
            "key": GDRIVE_API_KEY,
            "pageSize": 500,
            "orderBy": "name",
            "fields": "nextPageToken,files(id,name,mimeType,size,thumbnailLink)",
            "supportsAllDrives": "true",
            "includeItemsFromAllDrives": "true",
        }

        while True:
            resp = requests.get(url, params=params, timeout=15)
            resp.raise_for_status()
            payload = resp.json()
            for f in payload.get("files", []):
                name = str(f.get("name", "")).strip()
                mime = str(f.get("mimeType", "")).lower()
                file_id = str(f.get("id", "")).strip()
                if mime == "application/vnd.google-apps.folder":
                    sub_label = f"{folder_label} / {name}" if folder_label else name
                    queue.append((file_id, sub_label))
                    continue
                ext = Path(name).suffix.lower()
                if not (mime.startswith("audio/") or ext in ALLOWED_AUDIO_EXTENSIONS):
                    continue
                pal = _ART_PALETTES[idx % len(_ART_PALETTES)]
                idx += 1
                songs.append(
                    {
                        "id": sanitize_id(file_id),
                        "title": name,
                        "display_title": make_display_title(name),
                        "folder": folder_label,
                        "duration": "",
                        "size_mb": _format_size_mb(f.get("size")),
                        "drive_file_id": file_id,
                        "download_url": "",
                        "local_file": "",
                        "art_color_a": pal[0],
                        "art_color_b": pal[1],
                        "art_label": (folder_label or make_display_title(name))[:12],
                        "thumbnail_url": str(f.get("thumbnailLink", "")).strip(),
                        "source": "gdrive",
                    }
                )
            next_token = payload.get("nextPageToken")
            if not next_token:
                break
            params["pageToken"] = next_token

    songs.sort(key=lambda s: s["display_title"].lower())
    return songs


def _discover_unlisted_local_files(existing_ids: set[str], existing_files: set[str]) -> list[dict[str, Any]]:
    """Also include any audio files dropped directly into media/source/."""
    extras: list[dict[str, Any]] = []
    idx = len(existing_ids)
    for path in sorted(SOURCE_DIR.iterdir()):
        if not path.is_file() or path.suffix.lower() not in ALLOWED_AUDIO_EXTENSIONS:
            continue
        if path.name.lower() in existing_files:
            continue
        stem_id = sanitize_id(path.stem)
        if stem_id in existing_ids:
            continue
        pal = _ART_PALETTES[idx % len(_ART_PALETTES)]
        idx += 1
        extras.append(
            {
                "id": stem_id,
                "title": path.name,
                "display_title": make_display_title(path.name),
                "duration": "",
                "size_mb": _format_size_mb(path.stat().st_size),
                "drive_file_id": "",
                "download_url": "",
                "local_file": path.name,
                "art_color_a": pal[0],
                "art_color_b": pal[1],
                "art_label": make_display_title(path.name),
                "thumbnail_url": "",
                "source": "local",
            }
        )
    return extras


def list_songs(force_refresh: bool = False) -> list[dict[str, Any]]:
    """Return songs from Google Drive API (if configured), static JSON index, and local source dir."""
    global _cached_songs, _cached_at

    now = time.time()
    with _cache_lock:
        if not force_refresh and _cached_songs and (now - _cached_at) < GDRIVE_CACHE_TTL_SECONDS:
            base_songs = list(_cached_songs)
        else:
            base_songs = []
            if GDRIVE_FOLDER_ID and GDRIVE_API_KEY:
                try:
                    base_songs = _fetch_google_drive_folder()
                except Exception as exc:
                    logger.warning("Google Drive API fetch failed, falling back to songs_index.json: %s", exc)
                    base_songs = []
            if not base_songs:
                base_songs = _load_static_index()
            _cached_songs = list(base_songs)
            _cached_at = now

    existing_ids = {s["id"] for s in base_songs}
    existing_files = {
        s["local_file"].lower() for s in base_songs if s.get("local_file")
    } | {s["title"].lower() for s in base_songs}
    # Also exclude files saved with song_id prefix pattern (attached via UI)
    for song in base_songs:
        attached = find_local_source(song)
        if attached is not None:
            existing_files.add(attached.name.lower())

    extras = _discover_unlisted_local_files(existing_ids, existing_files)
    return base_songs + extras


def get_song_by_id(song_id: str) -> dict[str, Any] | None:
    clean_id = sanitize_id(song_id)
    for song in list_songs():
        if sanitize_id(song["id"]) == clean_id:
            return song
    return None


def invalidate_cache() -> None:
    global _cached_at
    with _cache_lock:
        _cached_at = 0.0


def find_local_source(song: dict[str, Any]) -> Path | None:
    """Locate an already-downloaded or uploaded source file for this song."""
    song_id = sanitize_id(str(song["id"]))

    explicit = str(song.get("local_file", "")).strip()
    if explicit:
        candidate = (SOURCE_DIR / Path(explicit).name)
        if candidate.exists() and candidate.is_file():
            return candidate

    title = str(song.get("title", "")).strip()
    if title:
        candidate = SOURCE_DIR / Path(title).name
        if candidate.exists() and candidate.is_file():
            return candidate

    for ext in ALLOWED_AUDIO_EXTENSIONS:
        candidate = SOURCE_DIR / f"{song_id}{ext}"
        if candidate.exists() and candidate.is_file():
            return candidate

    return None


def save_uploaded_source(song_id: str, filename: str, content_bytes: bytes) -> Path:
    """Save an uploaded audio file into media/source/<song_id>.<ext>."""
    clean_id = sanitize_id(song_id)
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        ext = ".mp3"
    # Remove any previous file with same song_id but different extension
    for old_ext in ALLOWED_AUDIO_EXTENSIONS:
        old = SOURCE_DIR / f"{clean_id}{old_ext}"
        if old.exists():
            old.unlink(missing_ok=True)
    dest = SOURCE_DIR / f"{clean_id}{ext}"
    dest.write_bytes(content_bytes)
    invalidate_cache()
    return dest


def _extract_gdrive_confirm_token(resp: requests.Response) -> str | None:
    for key, value in resp.cookies.items():
        if key.startswith("download_warning"):
            return value
    return None


def _stream_response_to_file(
    resp: requests.Response,
    dest_path: Path,
    progress_cb: Callable[[int], None] | None = None,
) -> Path:
    total = int(resp.headers.get("Content-Length") or 0)
    downloaded = 0
    tmp_path = dest_path.with_suffix(dest_path.suffix + ".part")
    with open(tmp_path, "wb") as fh:
        for chunk in resp.iter_content(chunk_size=65536):
            if not chunk:
                continue
            fh.write(chunk)
            downloaded += len(chunk)
            if total > 0 and progress_cb:
                pct = int(downloaded * 100 / total)
                progress_cb(min(100, pct))
    # Verify we didn't save a Google Drive HTML login/error page
    if tmp_path.stat().st_size < 4096:
        sample = tmp_path.read_bytes()[:256].lower()
        if b"<!doctype html" in sample or b"<html" in sample:
            tmp_path.unlink(missing_ok=True)
            raise RuntimeError(
                "Received an HTML page instead of audio. Make sure the Google Drive file is shared as 'Anyone with the link'."
            )
    tmp_path.replace(dest_path)
    return dest_path


def download_song_source(
    song: dict[str, Any],
    progress_cb: Callable[[int], None] | None = None,
) -> Path:
    """Download a song's original audio from Google Drive or direct URL into media/source/."""
    existing = find_local_source(song)
    if existing is not None:
        return existing

    song_id = sanitize_id(str(song["id"]))
    title = str(song.get("title", "track.mp3"))
    ext = Path(title).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        ext = ".mp3"
    dest = SOURCE_DIR / f"{song_id}{ext}"

    drive_file_id = str(song.get("drive_file_id", "")).strip()
    download_url = str(song.get("download_url", "")).strip()

    if drive_file_id:
        session = requests.Session()
        if GDRIVE_API_KEY:
            api_url = f"https://www.googleapis.com/drive/v3/files/{drive_file_id}"
            resp = session.get(
                api_url,
                params={"alt": "media", "key": GDRIVE_API_KEY},
                stream=True,
                timeout=60,
            )
            if resp.status_code == 200:
                return _stream_response_to_file(resp, dest, progress_cb)
            resp.close()

        # Public Google Drive direct download endpoint (bypasses interstitials)
        resp = session.get(
            "https://drive.usercontent.google.com/download",
            params={"id": drive_file_id, "export": "download", "confirm": "t"},
            stream=True,
            timeout=60,
        )
        if resp.status_code == 200 and "text/html" not in (resp.headers.get("Content-Type") or "").lower():
            return _stream_response_to_file(resp, dest, progress_cb)
        resp.close()

        # Fallback to uc?export=download endpoint (with confirm cookie handling)
        base_url = "https://drive.google.com/uc"
        resp = session.get(
            base_url,
            params={"export": "download", "id": drive_file_id},
            stream=True,
            timeout=60,
        )
        token = _extract_gdrive_confirm_token(resp)
        if token:
            resp.close()
            resp = session.get(
                base_url,
                params={"export": "download", "confirm": token, "id": drive_file_id},
                stream=True,
                timeout=60,
            )
        resp.raise_for_status()
        return _stream_response_to_file(resp, dest, progress_cb)

    if download_url:
        resp = requests.get(download_url, stream=True, timeout=60)
        resp.raise_for_status()
        return _stream_response_to_file(resp, dest, progress_cb)

    raise FileNotFoundError(
        "No Google Drive file ID or local audio file is linked to this song yet. "
        "Add a drive_file_id in data/songs_index.json, configure GDRIVE_FOLDER_ID + GDRIVE_API_KEY in .env, "
        "or attach an MP3/WAV from the card menu."
    )
