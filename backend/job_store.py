"""Thread-safe persistent job state store for vocal removal tasks."""

from __future__ import annotations

import json
import threading
import time
from pathlib import Path
from typing import Any

from .config import JOBS_STATE_PATH


class JobStore:
    """Stores per-song separation status, progress, and output metadata."""

    def __init__(self, state_path: Path = JOBS_STATE_PATH) -> None:
        self._path = state_path
        self._lock = threading.Lock()
        self._data: dict[str, dict[str, Any]] = {}
        self._load()

    def _load(self) -> None:
        if not self._path.exists():
            self._data = {}
            return
        try:
            raw = json.loads(self._path.read_text(encoding="utf-8"))
            if isinstance(raw, dict):
                # Mark any tasks interrupted during server restart as failed/retryable
                for song_id, entry in raw.items():
                    if isinstance(entry, dict) and entry.get("status") == "processing":
                        entry["status"] = "failed"
                        entry["progress"] = 0
                        entry["error"] = "Processing was interrupted by a server restart. Please retry."
                        entry["stage"] = "Interrupted"
                self._data = raw
        except Exception:
            self._data = {}

    def _save_unlocked(self) -> None:
        tmp_path = self._path.with_suffix(".tmp")
        tmp_path.write_text(
            json.dumps(self._data, indent=2, ensure_ascii=False),
            encoding="utf-8",
        )
        tmp_path.replace(self._path)

    def get(self, song_id: str) -> dict[str, Any]:
        with self._lock:
            entry = self._data.get(song_id)
            return dict(entry) if entry else {}

    def all(self) -> dict[str, dict[str, Any]]:
        with self._lock:
            return {k: dict(v) for k, v in self._data.items()}

    def update(self, song_id: str, **fields: Any) -> dict[str, Any]:
        with self._lock:
            current = dict(self._data.get(song_id, {}))
            current.update(fields)
            current["updated_at"] = time.time()
            self._data[song_id] = current
            self._save_unlocked()
            return dict(current)

    def delete(self, song_id: str) -> None:
        with self._lock:
            if song_id in self._data:
                del self._data[song_id]
                self._save_unlocked()


job_store = JobStore()
