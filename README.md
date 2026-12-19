# Remove Vocal

A clean, mobile-friendly full-stack **Remove Vocal** web app (PWA) with a white and royal blue theme (`#1976D2`), powered by **FastAPI**, **Demucs** (`htdemucs` CPU mode), and **FFmpeg** (320kbps MP3 export).

## Features

- **Clean Mobile-First UI**: Royal blue `#1976D2` top band with bold **Remove Vocal** title and bilingual real-time search bar (`Search songs / பாடல்களைத் தேடுக...`).
- **Two-Tab Bottom Navigation**: Strictly **Songs** and **Downloads**.
- **Google Drive & Local Support**: Load tracks directly from a Google Drive folder (API v3), edit `data/songs_index.json` with Drive file IDs, drop audio files into `media/source/`, or attach an MP3/WAV from any card's `⋮` menu.
- **Live Vocal Removal Progress**: Runs `htdemucs` on CPU with `--two-stems=vocals` and displays live percentage progress (`Processing: X% (Removing Vocals / குரல் நீக்கப்படுகிறது...)`).
- **Real-Time Dual-Stem Preview Mixer**: Bottom audio player slides up with live **Vocals (குரல்): 0%** and **Music (இசை): 100%** sliders plus seek bar and play/pause controls.
- **320kbps MP3 Export**: Instant download for pure karaoke (`0%` vocals / `100%` music) or custom FFmpeg-mixed 320kbps MP3 matching your slider levels.

## Quick Start (Windows)

1. Double-click `setup_and_run.bat`.
2. The script automatically:
   - Verifies **Python 3.10+** and **FFmpeg** in `PATH`
   - Creates and activates `.venv`
   - Installs CPU-only PyTorch, Demucs, FastAPI, uvicorn, and requests
   - Displays both your desktop URL (`http://localhost:8000`) and your **Mobile Wi-Fi URL** (`http://<YOUR-LAN-IP>:8000`)
   - Starts the server and opens the app in your browser

> **Need FFmpeg?** Run `winget install Gyan.FFmpeg` in PowerShell, then restart `setup_and_run.bat`.

## Connecting Google Drive

You can connect songs in any of three ways:

### Option A: Google Drive Folder API (Auto-load entire folder)
1. Share your Google Drive folder as **"Anyone with the link" (Viewer)**.
2. Copy the folder ID from its URL (`https://drive.google.com/drive/folders/<FOLDER_ID>`).
3. Put the folder ID and a Google Drive API v3 key into `.env`:
   ```env
   GDRIVE_FOLDER_ID=your_folder_id_here
   GDRIVE_API_KEY=your_api_key_here
   ```
4. Restart the server — all audio files in the folder appear automatically!

### Option B: Static `data/songs_index.json`
No API key needed. Share individual MP3/WAV files as **"Anyone with the link"** and fill in each file's `drive_file_id` inside `data/songs_index.json`.

### Option C: Local Files
- Drop `.mp3` / `.wav` / `.m4a` / `.flac` files directly into `media/source/`, **or**
- Tap **Remove Vocal** (or the `⋮` menu) on any card to pick a local audio file right from your phone or PC.

## Project Structure

```text
remove-vocal-app/
├── backend/
│   ├── main.py             # FastAPI endpoints & static PWA server
│   ├── config.py           # Environment & directory config
│   ├── drive_service.py    # Google Drive API v3 + static index + local source loader
│   ├── audio_processor.py  # Demucs htdemucs CPU pipeline + FFmpeg 320kbps converter/mixer
│   └── job_store.py        # Thread-safe persistent job state store
├── data/
│   └── songs_index.json    # Editable song catalog
├── frontend/
│   ├── index.html          # Single-page mobile-friendly UI
│   ├── styles.css          # White & royal blue (#1976D2) styling
│   ├── app.js              # Search, progress polling, dual-stem mixer, downloads
│   ├── manifest.json       # PWA manifest
│   ├── sw.js               # Service worker
│   └── icons/icon.svg      # App icon
├── requirements.txt
├── .env.example
└── setup_and_run.bat
```

## Accessing on Mobile (Same Wi-Fi)

1. Run `setup_and_run.bat` on your Windows PC.
2. Note the **Mobile URL** printed in the console (for example `http://192.168.1.15:8000`).
3. Open that URL in Chrome (Android) or Safari (iOS) on your phone.
4. Optional: Tap **"Add to Home Screen"** to install it as a standalone app!

## Vercel + Backend Hosting

- **Frontend (`*.vercel.app`)**: Deployed automatically from GitHub via `vercel.json` (static PWA with all 1,092 Google Drive songs preloaded and searchable).
- **Vocal Removal Backend (`Demucs` + `FFmpeg`)**: Because Demucs CPU separation needs Python, `torch`, `ffmpeg`, and persistent disk for multi-step background jobs, run the backend either:
  1. Locally via `setup_and_run.bat` (optionally exposed with Cloudflare Tunnel / ngrok), or
  2. Using the included `Dockerfile` on any container host (Railway, Render, Fly.io, Hugging Face Spaces).
- Then open your Vercel app with `?api=https://your-backend-url` once to connect it permanently in your browser.
