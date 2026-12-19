"""Demucs (htdemucs CPU mode) + FFmpeg 320kbps MP3 processing pipeline."""

from __future__ import annotations

import logging
import os
import re
import shutil
import subprocess
import sys
import threading
import time
from pathlib import Path
from typing import Any

from .config import (
    DEMUCS_MODEL,
    DEMUCS_SHIFTS,
    MP3_BITRATE,
    OUTPUT_DIR,
    SOURCE_DIR,
    STEMS_DIR,
    TMP_DIR,
)
from .drive_service import (
    download_song_source,
    find_local_source,
    safe_download_filename,
    sanitize_id,
)
from .job_store import job_store

logger = logging.getLogger(__name__)

_active_threads: dict[str, threading.Thread] = {}
_threads_lock = threading.Lock()
_PERCENT_RE = re.compile(r"(\d{1,3})%\|")


def get_song_stems_dir(song_id: str) -> Path:
    return STEMS_DIR / sanitize_id(song_id)


def get_vocals_mp3_path(song_id: str) -> Path:
    return get_song_stems_dir(song_id) / "vocals.mp3"


def get_music_mp3_path(song_id: str) -> Path:
    return get_song_stems_dir(song_id) / "music.mp3"


def get_default_output_path(song_id: str) -> Path:
    return OUTPUT_DIR / f"{sanitize_id(song_id)}_karaoke_320kbps.mp3"


def is_ffmpeg_available() -> bool:
    return shutil.which("ffmpeg") is not None


def is_demucs_available() -> bool:
    try:
        result = subprocess.run(
            [sys.executable, "-c", "import demucs"],
            capture_output=True,
            timeout=15,
            check=False,
        )
        return result.returncode == 0
    except Exception:
        return False


def format_size_mb(size_bytes: int) -> str:
    return f"{size_bytes / (1024 * 1024):.1f} MB"


def format_duration(seconds: float) -> str:
    total = max(0, int(round(seconds)))
    mins, secs = divmod(total, 60)
    return f"{mins}:{secs:02d}"


def probe_duration_seconds(audio_path: Path) -> float | None:
    """Use ffprobe to read track duration in seconds, if available."""
    ffprobe = shutil.which("ffprobe")
    if not ffprobe or not audio_path.exists():
        return None
    try:
        res = subprocess.run(
            [
                ffprobe,
                "-v",
                "error",
                "-show_entries",
                "format=duration",
                "-of",
                "default=noprint_wrappers=1:nokey=1",
                str(audio_path),
            ],
            capture_output=True,
            text=True,
            timeout=15,
            check=False,
        )
        if res.returncode == 0 and res.stdout.strip():
            return float(res.stdout.strip())
    except Exception:
        return None
    return None


def _convert_wav_to_mp3(input_wav: Path, output_mp3: Path, bitrate: str = MP3_BITRATE) -> None:
    """Convert a WAV stem to 320kbps MP3 using ffmpeg."""
    if not is_ffmpeg_available():
        raise RuntimeError(
            "FFmpeg was not found in PATH. Run setup_and_run.bat or install FFmpeg (winget install Gyan.FFmpeg)."
        )
    output_mp3.parent.mkdir(parents=True, exist_ok=True)
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(input_wav),
        "-vn",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        bitrate,
        str(output_mp3),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not output_mp3.exists():
        err_tail = (res.stderr or "")[-600:]
        raise RuntimeError(f"FFmpeg MP3 conversion failed: {err_tail}")


def mix_stems_to_mp3(song_id: str, vocals_pct: int, music_pct: int, title: str = "") -> Path:
    """Return a 320kbps MP3 mixed with exact Vocals % and Music % slider values."""
    clean_id = sanitize_id(song_id)
    vocals_pct = max(0, min(100, int(vocals_pct)))
    music_pct = max(0, min(100, int(music_pct)))

    vocals_path = get_vocals_mp3_path(clean_id)
    music_path = get_music_mp3_path(clean_id)
    default_out = get_default_output_path(clean_id)

    if not music_path.exists():
        raise FileNotFoundError("Karaoke track is not ready yet.")

    # Fast path: default pure karaoke instrumental (Vocals 0%, Music 100%)
    if vocals_pct == 0 and music_pct == 100:
        if not default_out.exists():
            shutil.copy2(music_path, default_out)
        return default_out

    if not is_ffmpeg_available():
        raise RuntimeError("FFmpeg is required to export a custom stem mix.")

    # Cache custom mixes keyed by slider levels
    out_path = OUTPUT_DIR / f"{clean_id}_v{vocals_pct}_m{music_pct}_320kbps.mp3"
    if out_path.exists() and out_path.stat().st_size > 0:
        return out_path

    if not vocals_path.exists():
        return default_out

    v_vol = round(vocals_pct / 100.0, 3)
    m_vol = round(music_pct / 100.0, 3)
    filter_complex = (
        f"[0:a]volume={m_vol}[m];"
        f"[1:a]volume={v_vol}[v];"
        "[m][v]amix=inputs=2:duration=longest:normalize=0[out]"
    )
    cmd = [
        "ffmpeg",
        "-y",
        "-i",
        str(music_path),
        "-i",
        str(vocals_path),
        "-filter_complex",
        filter_complex,
        "-map",
        "[out]",
        "-ar",
        "44100",
        "-ac",
        "2",
        "-codec:a",
        "libmp3lame",
        "-b:a",
        MP3_BITRATE,
        str(out_path),
    ]
    res = subprocess.run(cmd, capture_output=True, text=True, check=False)
    if res.returncode != 0 or not out_path.exists():
        err_tail = (res.stderr or "")[-600:]
        raise RuntimeError(f"FFmpeg stem mixing failed: {err_tail}")

    return out_path


def _find_demucs_outputs(run_tmp_dir: Path, source_path: Path) -> tuple[Path, Path]:
    """Locate vocals.wav and no_vocals.wav produced by demucs."""
    stem_dir = run_tmp_dir / DEMUCS_MODEL / source_path.stem
    vocals_wav = stem_dir / "vocals.wav"
    no_vocals_wav = stem_dir / "no_vocals.wav"
    if vocals_wav.exists() and no_vocals_wav.exists():
        return vocals_wav, no_vocals_wav

    # Fallback recursive search in case of filename normalization by demucs
    found_vocals = list(run_tmp_dir.rglob("vocals.wav"))
    found_music = list(run_tmp_dir.rglob("no_vocals.wav"))
    if found_vocals and found_music:
        return found_vocals[0], found_music[0]

    raise FileNotFoundError(
        f"Demucs finished but expected stems (vocals.wav / no_vocals.wav) were not found in {run_tmp_dir}"
    )


def _run_demucs_with_progress(song_id: str, source_path: Path, run_tmp_dir: Path) -> None:
    """Execute Demucs in fast htdemucs CPU mode and update job_store progress."""
    cmd = [
        sys.executable,
        "-m",
        "demucs",
        "-n",
        DEMUCS_MODEL,
        "--two-stems=vocals",
        "-d",
        "cpu",
        "--shifts",
        str(DEMUCS_SHIFTS),
        "-o",
        str(run_tmp_dir),
        str(source_path),
    ]
    logger.info("Starting Demucs for %s: %s", song_id, " ".join(cmd))

    env = os.environ.copy()
    env["PYTHONUNBUFFERED"] = "1"
    # Encourage clean progress output even when stderr is a pipe
    env["TQDM_DISABLE"] = "0"

    proc = subprocess.Popen(
        cmd,
        stdout=subprocess.PIPE,
        stderr=subprocess.PIPE,
        env=env,
    )

    last_pct = 15
    start_time = time.time()
    buf = ""
    stderr_tail: list[str] = []

    def update_pct(raw_pct: int) -> None:
        nonlocal last_pct
        mapped = 15 + int(raw_pct * 0.70)  # 15%..85%
        if mapped > last_pct:
            last_pct = min(85, mapped)
            job_store.update(
                song_id,
                status="processing",
                progress=last_pct,
                stage="Removing Vocals / குரல் நீக்கப்படுகிறது...",
            )

    assert proc.stderr is not None
    while True:
        chunk = proc.stderr.read(256)
        if not chunk:
            break
        text = chunk.decode("utf-8", errors="replace")
        buf += text
        stderr_tail.append(text)
        if len(stderr_tail) > 40:
            stderr_tail = stderr_tail[-40:]

        # Parse tqdm carriage-return updates
        parts = re.split(r"[\r\n]+", buf)
        buf = parts[-1]
        for part in parts[:-1]:
            match = _PERCENT_RE.search(part)
            if match:
                raw_pct = max(0, min(100, int(match.group(1))))
                update_pct(raw_pct)

        # Gentle fallback if tqdm didn't emit percentages on this console
        elapsed = time.time() - start_time
        if last_pct < 25 and elapsed > 12:
            est = min(40, 15 + int(elapsed / 3))
            if est > last_pct:
                last_pct = est
                job_store.update(
                    song_id,
                    status="processing",
                    progress=last_pct,
                    stage="Removing Vocals / குரல் நீக்கப்படுகிறது...",
                )

    return_code = proc.wait()
    if return_code != 0:
        detail = "".join(stderr_tail)[-800:].strip()
        raise RuntimeError(f"Demucs exited with code {return_code}: {detail}")


def _process_song_worker(song: dict[str, Any]) -> None:
    song_id = sanitize_id(str(song["id"]))
    run_tmp_dir = TMP_DIR / f"{song_id}_{int(time.time())}"
    try:
        # 1. Verify runtime dependencies early
        if not is_ffmpeg_available():
            raise RuntimeError(
                "FFmpeg not found in PATH. Install FFmpeg (e.g. winget install Gyan.FFmpeg) and restart."
            )
        if not is_demucs_available():
            raise RuntimeError(
                "Demucs is not installed in this Python environment. Run setup_and_run.bat."
            )

        # 2. Obtain source audio (local or Google Drive download)
        source_path = find_local_source(song)
        if source_path is None:
            job_store.update(
                song_id,
                status="processing",
                progress=3,
                stage="Downloading track from Google Drive...",
                error=None,
            )

            def on_dl_progress(pct: int) -> None:
                job_store.update(
                    song_id,
                    status="processing",
                    progress=max(3, min(14, int(pct * 0.14))),
                    stage="Downloading track...",
                )

            source_path = download_song_source(song, progress_cb=on_dl_progress)

        if not source_path.exists():
            raise FileNotFoundError(f"Source audio file not found: {source_path}")

        job_store.update(
            song_id,
            status="processing",
            progress=15,
            stage="Removing Vocals / குரல் நீக்கப்படுகிறது...",
            source_file=source_path.name,
            error=None,
        )

        # 3. Run Demucs (htdemucs CPU mode, two stems: vocals & no_vocals)
        run_tmp_dir.mkdir(parents=True, exist_ok=True)
        _run_demucs_with_progress(song_id, source_path, run_tmp_dir)

        vocals_wav, no_vocals_wav = _find_demucs_outputs(run_tmp_dir, source_path)

        # 4. Convert both stems to 320kbps MP3 via FFmpeg
        stems_dir = get_song_stems_dir(song_id)
        stems_dir.mkdir(parents=True, exist_ok=True)
        vocals_mp3 = get_vocals_mp3_path(song_id)
        music_mp3 = get_music_mp3_path(song_id)
        default_out = get_default_output_path(song_id)

        job_store.update(
            song_id,
            status="processing",
            progress=87,
            stage="Encoding instrumental MP3 (320kbps)...",
        )
        _convert_wav_to_mp3(no_vocals_wav, music_mp3, bitrate=MP3_BITRATE)

        job_store.update(
            song_id,
            status="processing",
            progress=94,
            stage="Encoding vocals stem (320kbps)...",
        )
        _convert_wav_to_mp3(vocals_wav, vocals_mp3, bitrate=MP3_BITRATE)

        shutil.copy2(music_mp3, default_out)

        # Clear stale custom mixes if re-processing
        for old_mix in OUTPUT_DIR.glob(f"{song_id}_v*_m*_320kbps.mp3"):
            old_mix.unlink(missing_ok=True)

        # 5. Collect output metadata
        duration_sec = probe_duration_seconds(default_out)
        output_size_bytes = default_out.stat().st_size

        job_store.update(
            song_id,
            status="ready",
            progress=100,
            stage="Ready / தயார்",
            error=None,
            output_file=default_out.name,
            download_filename=safe_download_filename(str(song.get("title", song_id)), "Karaoke 320kbps"),
            output_size_bytes=output_size_bytes,
            output_size_mb=format_size_mb(output_size_bytes),
            duration_seconds=duration_sec,
            duration=format_duration(duration_sec) if duration_sec else song.get("duration", ""),
            completed_at=time.time(),
        )
        logger.info("Finished processing %s -> %s", song_id, default_out)
    except Exception as exc:
        logger.exception("Vocal removal failed for %s", song_id)
        job_store.update(
            song_id,
            status="failed",
            progress=0,
            stage="Failed",
            error=str(exc),
        )
    finally:
        if run_tmp_dir.exists():
            shutil.rmtree(run_tmp_dir, ignore_errors=True)
        with _threads_lock:
            _active_threads.pop(song_id, None)


def start_vocal_removal(song: dict[str, Any]) -> dict[str, Any]:
    """Kick off background vocal removal if not already running for this song."""
    song_id = sanitize_id(str(song["id"]))
    with _threads_lock:
        existing_thread = _active_threads.get(song_id)
        if existing_thread and existing_thread.is_alive():
            return job_store.get(song_id)

        state = job_store.update(
            song_id,
            status="processing",
            progress=1,
            stage="Starting / தொடங்குகிறது...",
            error=None,
            title=song.get("title", song_id),
        )

        worker = threading.Thread(
            target=_process_song_worker,
            args=(dict(song),),
            name=f"demucs-{song_id}",
            daemon=True,
        )
        _active_threads[song_id] = worker
        worker.start()
        return state


def delete_song_outputs(song_id: str) -> None:
    """Remove generated stems and karaoke MP3s for a song (keeps source audio)."""
    clean_id = sanitize_id(song_id)
    stems_dir = get_song_stems_dir(clean_id)
    if stems_dir.exists():
        shutil.rmtree(stems_dir, ignore_errors=True)
    default_out = get_default_output_path(clean_id)
    default_out.unlink(missing_ok=True)
    for mix in OUTPUT_DIR.glob(f"{clean_id}_v*_m*_320kbps.mp3"):
        mix.unlink(missing_ok=True)
    job_store.delete(clean_id)


def get_song_runtime_status(song: dict[str, Any]) -> dict[str, Any]:
    """Merge persisted job state with actual files on disk."""
    song_id = sanitize_id(str(song["id"]))
    state = job_store.get(song_id)
    music_ok = get_music_mp3_path(song_id).exists()
    vocals_ok = get_vocals_mp3_path(song_id).exists()
    default_out = get_default_output_path(song_id)
    local_source = find_local_source(song)

    has_source = bool(
        local_source is not None
        or song.get("drive_file_id")
        or song.get("download_url")
    )

    with _threads_lock:
        is_running = song_id in _active_threads and _active_threads[song_id].is_alive()

    if is_running or state.get("status") == "processing":
        status = "processing"
    elif music_ok:
        status = "ready"
    elif state.get("status") == "failed":
        status = "failed"
    else:
        status = "default"

    size_mb = song.get("size_mb", "")
    output_size_mb = state.get("output_size_mb", "")
    if music_ok and not output_size_mb and default_out.exists():
        output_size_mb = format_size_mb(default_out.stat().st_size)

    return {
        "status": status,
        "progress": 100 if status == "ready" else int(state.get("progress", 0)),
        "stage": "Ready / தயார்" if status == "ready" else state.get("stage", ""),
        "error": state.get("error"),
        "has_source": has_source,
        "has_local_source": local_source is not None,
        "has_vocals_stem": vocals_ok,
        "has_music_stem": music_ok,
        "output_size_mb": output_size_mb or size_mb,
        "duration": state.get("duration") or song.get("duration", ""),
        "completed_at": state.get("completed_at"),
    }


def list_source_dir_files() -> list[Path]:
    """Utility returning all audio files inside media/source."""
    return sorted(
        p for p in SOURCE_DIR.iterdir()
        if p.is_file() and p.suffix.lower() in {".mp3", ".wav", ".m4a", ".flac", ".ogg"}
    )
