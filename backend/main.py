"""FastAPI server for the Remove Vocal mobile-friendly full-stack app."""

from __future__ import annotations

import logging
from pathlib import Path
from typing import Any
from urllib.parse import quote

from fastapi import FastAPI, File, HTTPException, Query, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse, JSONResponse
from fastapi.staticfiles import StaticFiles

from .audio_processor import (
    delete_song_outputs,
    format_duration,
    format_size_mb,
    get_default_output_path,
    get_music_mp3_path,
    get_song_runtime_status,
    get_vocals_mp3_path,
    is_demucs_available,
    is_ffmpeg_available,
    mix_stems_to_mp3,
    probe_duration_seconds,
    start_vocal_removal,
)
from .config import (
    ALLOWED_AUDIO_EXTENSIONS,
    FRONTEND_DIR,
    GDRIVE_API_KEY,
    GDRIVE_FOLDER_ID,
    MP3_BITRATE,
)
from .drive_service import (
    get_song_by_id,
    invalidate_cache,
    list_songs,
    safe_download_filename,
    sanitize_id,
    save_uploaded_source,
)

logging.basicConfig(
    level=logging.INFO,
    format="%(asctime)s [%(levelname)s] %(name)s: %(message)s",
)
logger = logging.getLogger(__name__)

app = FastAPI(title="Remove Vocal API", version="1.0.0")

app.add_middleware(
    CORSMiddleware,
    allow_origins=["*"],
    allow_credentials=False,
    allow_methods=["*"],
    allow_headers=["*"],
)


def _content_disposition_attachment(filename: str) -> dict[str, str]:
    ascii_fallback = "".join(ch if ord(ch) < 128 and ch not in '"\\' else "_" for ch in filename)
    if not ascii_fallback.lower().endswith(".mp3"):
        ascii_fallback += ".mp3"
    encoded = quote(filename)
    return {
        "Content-Disposition": f'attachment; filename="{ascii_fallback}"; filename*=UTF-8\'\'{encoded}'
    }


def _enrich_song(song: dict[str, Any]) -> dict[str, Any]:
    runtime = get_song_runtime_status(song)
    enriched = dict(song)
    enriched.update(runtime)
    return enriched


@app.get("/api/health")
def health_check() -> dict[str, Any]:
    return {
        "status": "ok",
        "ffmpeg": is_ffmpeg_available(),
        "demucs": is_demucs_available(),
        "gdrive_configured": bool(GDRIVE_FOLDER_ID and GDRIVE_API_KEY),
        "bitrate": MP3_BITRATE,
    }


@app.get("/api/songs")
def api_list_songs(
    q: str = Query(default="", description="Filter songs by title"),
    refresh: bool = Query(default=False, description="Force refresh Google Drive listing"),
) -> dict[str, Any]:
    if refresh:
        invalidate_cache()
    songs = [_enrich_song(s) for s in list_songs(force_refresh=refresh)]
    term = q.strip().lower()
    if term:
        songs = [
            s
            for s in songs
            if term in s["title"].lower() or term in s.get("display_title", "").lower()
        ]
    return {"songs": songs, "count": len(songs)}


@app.get("/api/songs/{song_id}")
def api_get_song(song_id: str) -> dict[str, Any]:
    song = get_song_by_id(song_id)
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")
    return _enrich_song(song)


@app.get("/api/downloads")
def api_list_downloads(q: str = Query(default="")) -> dict[str, Any]:
    ready_songs = [
        _enrich_song(s)
        for s in list_songs()
        if get_song_runtime_status(s)["status"] == "ready"
    ]
    term = q.strip().lower()
    if term:
        ready_songs = [
            s
            for s in ready_songs
            if term in s["title"].lower() or term in s.get("display_title", "").lower()
        ]
    ready_songs.sort(key=lambda s: float(s.get("completed_at") or 0), reverse=True)
    return {"downloads": ready_songs, "count": len(ready_songs)}


@app.post("/api/songs/{song_id}/process")
def api_process_song(song_id: str) -> dict[str, Any]:
    song = get_song_by_id(song_id)
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")

    runtime = get_song_runtime_status(song)
    if not runtime["has_source"] and runtime["status"] != "ready":
        raise HTTPException(
            status_code=400,
            detail=(
                "No audio source is linked to this track yet. "
                "Add a Google Drive file ID in data/songs_index.json, configure .env, "
                "or attach a local MP3/WAV from the card menu."
            ),
        )

    state = start_vocal_removal(song)
    return {"song": _enrich_song(song), "job": state}


@app.post("/api/songs/{song_id}/upload")
async def api_upload_source(
    song_id: str,
    file: UploadFile = File(...),
    auto_process: bool = Query(default=False),
) -> dict[str, Any]:
    song = get_song_by_id(song_id)
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")

    filename = file.filename or "audio.mp3"
    ext = Path(filename).suffix.lower()
    if ext not in ALLOWED_AUDIO_EXTENSIONS:
        raise HTTPException(
            status_code=400,
            detail=f"Unsupported audio format '{ext}'. Allowed: MP3, WAV, M4A, FLAC, OGG, AAC.",
        )

    content = await file.read()
    if not content:
        raise HTTPException(status_code=400, detail="Uploaded file is empty.")

    saved_path = save_uploaded_source(song_id, filename, content)
    dur_sec = probe_duration_seconds(saved_path)
    logger.info("Uploaded local source for %s: %s (%s)", song_id, saved_path.name, format_size_mb(len(content)))

    if auto_process:
        start_vocal_removal(song)

    enriched = _enrich_song(song)
    enriched["uploaded_size_mb"] = format_size_mb(len(content))
    if dur_sec:
        enriched["duration"] = format_duration(dur_sec)
    return {"song": enriched}


@app.get("/api/songs/{song_id}/status")
def api_song_status(song_id: str) -> dict[str, Any]:
    song = get_song_by_id(song_id)
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")
    return _enrich_song(song)


@app.get("/api/songs/{song_id}/stem/{stem}")
def api_stream_stem(song_id: str, stem: str) -> FileResponse:
    if stem not in {"vocals", "music"}:
        raise HTTPException(status_code=400, detail="Stem must be 'vocals' or 'music'")

    clean_id = sanitize_id(song_id)
    path = get_vocals_mp3_path(clean_id) if stem == "vocals" else get_music_mp3_path(clean_id)
    if not path.exists():
        raise HTTPException(status_code=404, detail=f"Stem '{stem}' is not ready yet")

    return FileResponse(
        path=path,
        media_type="audio/mpeg",
        headers={"Accept-Ranges": "bytes", "Cache-Control": "no-cache"},
    )


@app.get("/api/songs/{song_id}/download")
def api_download_karaoke(
    song_id: str,
    vocals: int = Query(default=0, ge=0, le=100),
    music: int = Query(default=100, ge=0, le=100),
) -> FileResponse:
    song = get_song_by_id(song_id)
    if not song:
        raise HTTPException(status_code=404, detail="Song not found")

    try:
        out_path = mix_stems_to_mp3(song_id, vocals_pct=vocals, music_pct=music, title=song["title"])
    except FileNotFoundError:
        raise HTTPException(status_code=404, detail="Karaoke MP3 is not ready yet")
    except RuntimeError as exc:
        raise HTTPException(status_code=500, detail=str(exc))

    label = "Karaoke 320kbps" if (vocals == 0 and music == 100) else f"Mix V{vocals}-M{music} 320kbps"
    dl_name = safe_download_filename(song["title"], label)
    return FileResponse(
        path=out_path,
        media_type="audio/mpeg",
        headers=_content_disposition_attachment(dl_name),
    )


@app.delete("/api/songs/{song_id}/outputs")
def api_delete_outputs(song_id: str) -> JSONResponse:
    clean_id = sanitize_id(song_id)
    delete_song_outputs(clean_id)
    return JSONResponse({"deleted": True, "id": clean_id})


# Serve static frontend assets & PWA files
if FRONTEND_DIR.exists():
    app.mount("/static", StaticFiles(directory=str(FRONTEND_DIR)), name="static")


@app.get("/manifest.json")
def serve_manifest() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "manifest.json", media_type="application/manifest+json")


@app.get("/sw.js")
def serve_sw() -> FileResponse:
    return FileResponse(
        FRONTEND_DIR / "sw.js",
        media_type="application/javascript",
        headers={"Cache-Control": "no-cache"},
    )


@app.get("/")
def serve_index() -> FileResponse:
    return FileResponse(FRONTEND_DIR / "index.html", media_type="text/html")
