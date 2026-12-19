(() => {
  "use strict";

  // Allow connecting a hosted Demucs FastAPI backend via ?api=https://your-backend-url
  const params = new URLSearchParams(window.location.search);
  const apiParam = params.get("api");
  if (apiParam !== null) {
    const cleaned = apiParam.trim().replace(/\/+$/, "");
    if (cleaned) localStorage.setItem("remove_vocal_api_base", cleaned);
    else localStorage.removeItem("remove_vocal_api_base");
  }
  const API_BASE = (localStorage.getItem("remove_vocal_api_base") || "").replace(/\/+$/, "");
  function apiUrl(path) {
    return `${API_BASE}${path}`;
  }

  const state = {
    songs: [],
    staticMode: false,
    localOutputs: {}, // songId -> { musicUrl, vocalsUrl, karaokeUrl, karaokeMp3Blob, musicL, musicR, vocalL, vocalR, sampleRate }
    activeTab: "songs",
    searchQuery: "",
    activeSongId: null,
    pollTimer: null,
    toastTimer: null,
    vocalsPct: 0,
    musicPct: 100,
    lastVocalsPct: 50,
    lastMusicPct: 100,
    isPlaying: false,
    isSeeking: false,
    audioLoadedForId: null,
    menuSongId: null,
    pendingUploadSongId: null,
    pendingUploadAutoProcess: false,
    visibleLimit: 40,
  };

  // DOM References
  const contentArea = document.getElementById("contentArea");
  const searchInput = document.getElementById("searchInput");
  const clearSearchBtn = document.getElementById("clearSearchBtn");
  const songsView = document.getElementById("songsView");
  const downloadsView = document.getElementById("downloadsView");
  const songsList = document.getElementById("songsList");
  const downloadsList = document.getElementById("downloadsList");
  const navTabs = document.querySelectorAll(".nav-tab");

  // Player DOM
  const playerPanel = document.getElementById("playerPanel");
  const playerTitle = document.getElementById("playerTitle");
  const playerPlayPauseBtn = document.getElementById("playerPlayPauseBtn");
  const playerPlayIcon = document.getElementById("playerPlayIcon");
  const playerPauseIcon = document.getElementById("playerPauseIcon");
  const playerCloseBtn = document.getElementById("playerCloseBtn");
  const playerSeekRow = document.getElementById("playerSeekRow");
  const playerSeekBar = document.getElementById("playerSeekBar");
  const playerCurrentTime = document.getElementById("playerCurrentTime");
  const playerDuration = document.getElementById("playerDuration");
  const playerProcessingRow = document.getElementById("playerProcessingRow");
  const playerProgressFill = document.getElementById("playerProgressFill");
  const playerProgressPct = document.getElementById("playerProgressPct");
  const playerProgressText = document.getElementById("playerProgressText");

  const vocalsLabel = document.getElementById("vocalsLabel");
  const vocalsSlider = document.getElementById("vocalsSlider");
  const vocalsPctEl = document.getElementById("vocalsPct");
  const vocalsMuteBtn = document.getElementById("vocalsMuteBtn");
  const vocalsMutedIcon = document.getElementById("vocalsMutedIcon");
  const vocalsOnIcon = document.getElementById("vocalsOnIcon");

  const musicLabel = document.getElementById("musicLabel");
  const musicSlider = document.getElementById("musicSlider");
  const musicPctEl = document.getElementById("musicPct");
  const musicMuteBtn = document.getElementById("musicMuteBtn");
  const musicMutedIcon = document.getElementById("musicMutedIcon");
  const musicOnIcon = document.getElementById("musicOnIcon");

  const playerDownloadBtn = document.getElementById("playerDownloadBtn");
  const playerDownloadBtnText = document.getElementById("playerDownloadBtnText");

  // Dual Audio Elements
  const musicAudio = document.getElementById("musicAudio");
  const vocalsAudio = document.getElementById("vocalsAudio");

  // Action Sheet & File Upload
  const localAudioInput = document.getElementById("localAudioInput");
  const menuBackdrop = document.getElementById("menuBackdrop");
  const actionSheetTitle = document.getElementById("actionSheetTitle");
  const actionUploadAndProcess = document.getElementById("actionUploadAndProcess");
  const actionUploadOnly = document.getElementById("actionUploadOnly");
  const actionDeleteOutputs = document.getElementById("actionDeleteOutputs");
  const actionCancel = document.getElementById("actionCancel");
  const toastEl = document.getElementById("toast");

  function showToast(message, durationMs = 3400) {
    toastEl.textContent = message;
    toastEl.classList.remove("hidden");
    if (state.toastTimer) clearTimeout(state.toastTimer);
    state.toastTimer = setTimeout(() => {
      toastEl.classList.add("hidden");
    }, durationMs);
  }

  function escapeHtml(str) {
    return String(str ?? "")
      .replace(/&/g, "&amp;")
      .replace(/</g, "&lt;")
      .replace(/>/g, "&gt;")
      .replace(/"/g, "&quot;")
      .replace(/'/g, "&#39;");
  }

  function formatTime(sec) {
    if (!Number.isFinite(sec) || sec < 0) return "0:00";
    const total = Math.floor(sec);
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function getSongById(id) {
    return state.songs.find((s) => s.id === id) || null;
  }

  function filteredSongs(list) {
    const q = state.searchQuery.trim().toLowerCase();
    if (!q) return list;
    return list.filter(
      (s) =>
        (s.title || "").toLowerCase().includes(q) ||
        (s.display_title || "").toLowerCase().includes(q)
    );
  }

  function paintSliderTrack(slider, value) {
    const pct = Math.max(0, Math.min(100, Number(value) || 0));
    slider.style.background = `linear-gradient(to right, #1976D2 0%, #1976D2 ${pct}%, #C7D7EA ${pct}%, #C7D7EA 100%)`;
  }

  function updateMixerUI() {
    vocalsSlider.value = String(state.vocalsPct);
    vocalsLabel.textContent = `Vocals (குரல்): ${state.vocalsPct}%`;
    vocalsPctEl.textContent = `${state.vocalsPct}%`;
    paintSliderTrack(vocalsSlider, state.vocalsPct);
    const vMuted = state.vocalsPct === 0;
    vocalsMutedIcon.classList.toggle("hidden", !vMuted);
    vocalsOnIcon.classList.toggle("hidden", vMuted);
    vocalsMuteBtn.classList.toggle("active", !vMuted);

    musicSlider.value = String(state.musicPct);
    musicLabel.textContent = `Music (இசை): ${state.musicPct}%`;
    musicPctEl.textContent = `${state.musicPct}%`;
    paintSliderTrack(musicSlider, state.musicPct);
    const mMuted = state.musicPct === 0;
    musicMutedIcon.classList.toggle("hidden", !mMuted);
    musicOnIcon.classList.toggle("hidden", mMuted);
    musicMuteBtn.classList.toggle("active", !mMuted);

    // Apply live volume to dual stem audio elements
    musicAudio.volume = state.musicPct / 100;
    vocalsAudio.volume = state.vocalsPct / 100;
    musicAudio.muted = mMuted;
    vocalsAudio.muted = vMuted;
  }

  function buildThumbnailHtml(song) {
    if (song.thumbnail_url) {
      return `
        <div class="song-thumb" style="background:${escapeHtml(song.art_color_a || "#1976D2")}">
          <img src="${escapeHtml(song.thumbnail_url)}" alt="" loading="lazy" />
        </div>`;
    }
    const colorA = escapeHtml(song.art_color_a || "#1E3A5F");
    const colorB = escapeHtml(song.art_color_b || "#64B5F6");
    const label = escapeHtml(song.art_label || song.display_title || "");
    return `
      <div class="song-thumb" style="background: linear-gradient(145deg, ${colorA}, ${colorB});">
        <svg class="song-thumb-note" viewBox="0 0 24 24" aria-hidden="true">
          <path d="M9 18V5l12-2v13" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
          <circle cx="6" cy="18" r="3" fill="currentColor" />
          <circle cx="18" cy="16" r="3" fill="currentColor" />
        </svg>
        <div class="song-thumb-label">${label}</div>
      </div>`;
  }

  function renderSongCard(song, isDownloadsTab = false) {
    const isPlayingThis = state.activeSongId === song.id && state.isPlaying;
    const isSelectedThis = state.activeSongId === song.id;
    const folderLabel = song.folder ? String(song.folder).replace(/_/g, " ") : "";
    const metaParts = [];
    if (song.duration) metaParts.push(song.duration);
    const sizeText = isDownloadsTab
      ? song.output_size_mb || song.size_mb
      : song.size_mb || song.output_size_mb;
    if (sizeText) metaParts.push(sizeText);
    if (metaParts.length === 0 && folderLabel) metaParts.push(folderLabel);
    const metaJoined = metaParts.join(" • ") || "Audio track";

    const cardClass = `song-card${isSelectedThis ? " is-playing" : ""}`;

    if (song.status === "ready") {
      return `
        <article class="${cardClass}" data-id="${escapeHtml(song.id)}">
          ${buildThumbnailHtml(song)}
          <div class="song-body">
            <div class="song-title" title="${escapeHtml(song.title)}">${escapeHtml(song.title)}</div>
            <div class="song-meta-row">
              <div class="song-meta">${escapeHtml(metaJoined)}${isDownloadsTab ? " • 320kbps" : ""}</div>
              <span class="status-badge ready">Ready / தயார்</span>
            </div>
            <div class="card-actions-ready">
              <button class="btn btn-outline" type="button" data-action="preview" data-id="${escapeHtml(song.id)}">
                ${
                  isPlayingThis
                    ? `<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="6" y="5" width="4" height="14" rx="1" fill="currentColor"/><rect x="14" y="5" width="4" height="14" rx="1" fill="currentColor"/></svg> Pause`
                    : `<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M8 5.14v13.72a1 1 0 001.5.86l11-6.86a1 1 0 000-1.72l-11-6.86A1 1 0 008 5.14z" fill="currentColor"/></svg> Play Preview`
                }
              </button>
              <button class="btn btn-primary" type="button" data-action="download" data-id="${escapeHtml(song.id)}">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <path d="M12 3v12m0 0l-4-4m4 4l4-4" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" stroke-linejoin="round" />
                  <path d="M4 17v2a2 2 0 002 2h12a2 2 0 002-2v-2" fill="none" stroke="currentColor" stroke-width="2.2" stroke-linecap="round" />
                </svg>
                Download MP3
              </button>
              ${
                isDownloadsTab
                  ? `<button class="btn-icon-delete" type="button" data-action="delete" data-id="${escapeHtml(song.id)}" aria-label="Delete karaoke file">
                      <svg viewBox="0 0 24 24" aria-hidden="true">
                        <polyline points="3 6 5 6 21 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                        <path d="M8 6V4h8v2M19 6l-1 14H6L5 6" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" />
                      </svg>
                    </button>`
                  : ""
              }
            </div>
          </div>
        </article>`;
    }

    if (song.status === "processing") {
      const pct = Math.max(0, Math.min(100, Number(song.progress) || 0));
      return `
        <article class="${cardClass}" data-id="${escapeHtml(song.id)}">
          ${buildThumbnailHtml(song)}
          <div class="song-body">
            <div class="song-title" title="${escapeHtml(song.title)}">${escapeHtml(song.title)}</div>
            <div class="song-meta">${escapeHtml(metaJoined)}</div>
            <div class="progress-wrap">
              <div class="progress-row">
                <div class="progress-track">
                  <div class="progress-fill" style="width:${pct}%"></div>
                </div>
                <span class="progress-pct">${pct}%</span>
              </div>
              <div class="progress-caption">Processing: ${pct}% (Removing Vocals / குரல் நீக்கப்படுகிறது...)</div>
            </div>
          </div>
        </article>`;
    }

    // Default or Failed state
    const isFailed = song.status === "failed";
    return `
      <article class="${cardClass}" data-id="${escapeHtml(song.id)}">
        ${buildThumbnailHtml(song)}
        <div class="song-body">
          <div class="song-title" title="${escapeHtml(song.title)}">${escapeHtml(song.title)}</div>
          <div class="card-actions-default">
            <div class="song-meta-stacked">
              ${song.duration ? `<span>${escapeHtml(song.duration)}</span>` : ""}
              ${song.size_mb ? `<span>${escapeHtml(song.size_mb)}</span>` : ""}
              ${!song.duration && !song.size_mb ? `<span>${escapeHtml(folderLabel || "MP3")}</span>` : ""}
            </div>
            <div class="default-right-group">
              ${isFailed ? `<span class="status-badge failed">Retry</span>` : ""}
              <button class="btn btn-remove-vocal" type="button" data-action="process" data-id="${escapeHtml(song.id)}">
                <span class="btn-remove-top">
                  <svg viewBox="0 0 24 24" aria-hidden="true">
                    <circle cx="6" cy="6" r="3" fill="none" stroke="currentColor" stroke-width="2" />
                    <circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" stroke-width="2" />
                    <line x1="20" y1="4" x2="8.12" y2="15.88" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                    <line x1="14.47" y1="14.48" x2="20" y2="20" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                    <line x1="8.12" y1="8.12" x2="12" y2="12" stroke="currentColor" stroke-width="2" stroke-linecap="round" />
                  </svg>
                  Remove Vocal
                </span>
                <span class="btn-remove-sub">குரலை நீக்கு</span>
              </button>
              <button class="btn-icon-more" type="button" data-action="menu" data-id="${escapeHtml(song.id)}" aria-label="More options">
                <svg viewBox="0 0 24 24" aria-hidden="true">
                  <circle cx="12" cy="5" r="1.8" fill="currentColor" />
                  <circle cx="12" cy="12" r="1.8" fill="currentColor" />
                  <circle cx="12" cy="19" r="1.8" fill="currentColor" />
                </svg>
              </button>
            </div>
          </div>
          ${isFailed && song.error ? `<div class="error-text">${escapeHtml(song.error)}</div>` : ""}
        </div>
      </article>`;
  }

  function renderLists() {
    const visibleSongs = filteredSongs(state.songs);
    if (visibleSongs.length === 0) {
      songsList.innerHTML = `
        <div class="empty-state">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M9 18V5l12-2v13" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            <circle cx="6" cy="18" r="3" fill="none" stroke="currentColor" stroke-width="1.8" />
            <circle cx="18" cy="16" r="3" fill="none" stroke="currentColor" stroke-width="1.8" />
          </svg>
          <h3>${state.searchQuery ? "No matching songs" : "No songs available"}</h3>
          <p>${state.searchQuery ? "Try a different search keyword." : "Add tracks to data/songs_index.json or configure Google Drive."}</p>
        </div>`;
    } else {
      const slice = visibleSongs.slice(0, state.visibleLimit);
      let html = slice.map((s) => renderSongCard(s, false)).join("");
      if (visibleSongs.length > slice.length) {
        const remaining = visibleSongs.length - slice.length;
        html += `<button class="btn btn-outline" type="button" data-action="load-more" style="width:100%; height:38px; margin-top:2px;">Load more (${remaining} left)</button>`;
      }
      songsList.innerHTML = html;
    }

    const readySongs = filteredSongs(state.songs.filter((s) => s.status === "ready")).sort(
      (a, b) => Number(b.completed_at || 0) - Number(a.completed_at || 0)
    );
    if (readySongs.length === 0) {
      downloadsList.innerHTML = `
        <div class="empty-state">
          <svg viewBox="0 0 24 24" aria-hidden="true">
            <path d="M12 4v11m0 0l-4-4m4 4l4-4" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round" />
            <path d="M5 18h14" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" />
          </svg>
          <h3>${state.searchQuery ? "No matching downloads" : "No karaoke MP3s yet"}</h3>
          <p>Tap "Remove Vocal" on any song to create a 320kbps karaoke MP3.</p>
        </div>`;
    } else {
      downloadsList.innerHTML = readySongs.map((s) => renderSongCard(s, true)).join("");
    }
  }

  function renderPlayerPanel() {
    const song = getSongById(state.activeSongId);
    if (!song) {
      playerPanel.classList.add("hidden");
      return;
    }

    playerPanel.classList.remove("hidden");
    const shortTitle = song.display_title || song.title.replace(/\.[^/.]+$/, "");
    playerTitle.textContent = `${shortTitle} (Karaoke Version)`;

    const isReady = song.status === "ready";
    const isProcessing = song.status === "processing";

    playerPlayPauseBtn.disabled = !isReady;
    playerPlayIcon.classList.toggle("hidden", state.isPlaying && isReady);
    playerPauseIcon.classList.toggle("hidden", !(state.isPlaying && isReady));

    playerSeekRow.classList.toggle("hidden", !isReady);
    playerProcessingRow.classList.toggle("hidden", !isProcessing);

    if (isProcessing) {
      const pct = Math.max(0, Math.min(100, Number(song.progress) || 0));
      playerProgressFill.style.width = `${pct}%`;
      playerProgressPct.textContent = `${pct}%`;
      playerProgressText.textContent = `Processing: ${pct}% (Removing Vocals / குரல் நீக்கப்படுகிறது...)`;
    }

    vocalsSlider.disabled = !isReady;
    musicSlider.disabled = !isReady;
    playerDownloadBtn.disabled = !isReady;
    playerDownloadBtnText.textContent = isProcessing
      ? `Processing ${Math.max(0, Number(song.progress) || 0)}%...`
      : "Download Karaoke MP3 (320kbps)";
  }

  async function fetchSongs() {
    try {
      const res = await fetch(apiUrl("/api/songs"), { cache: "no-store" });
      if (!res.ok) throw new Error(`HTTP ${res.status}`);
      const contentType = (res.headers.get("content-type") || "").toLowerCase();
      if (!contentType.includes("application/json")) {
        throw new Error("API endpoint returned non-JSON (static hosting)");
      }
      const data = await res.json();
      const prevSong = getSongById(state.activeSongId);
      const prevStatus = prevSong ? prevSong.status : null;

      state.staticMode = false;
      state.songs = Array.isArray(data.songs) ? data.songs : [];

      const activeNow = getSongById(state.activeSongId);
      if (activeNow && prevStatus === "processing" && activeNow.status === "ready") {
        showToast(`${activeNow.display_title || activeNow.title} is ready!`);
        loadAudioStems(activeNow.id, false);
      } else if (activeNow && prevStatus === "processing" && activeNow.status === "failed") {
        showToast(activeNow.error || "Vocal removal failed.", 4800);
      }

      renderLists();
      renderPlayerPanel();
      managePolling();
    } catch (err) {
      // Static Vercel deployment fallback: load all 1,092 songs from songs_index.json
      if (state.songs.length === 0) {
        try {
          const fallbackRes = await fetch("/static/songs_index.json", { cache: "no-store" });
          if (fallbackRes.ok) {
            const raw = await fallbackRes.json();
            const list = Array.isArray(raw.songs) ? raw.songs : [];
            state.staticMode = true;
            state.songs = list.map((s) => ({
              ...s,
              status: "default",
              progress: 0,
              has_source: Boolean(s.drive_file_id || s.local_file || s.download_url),
            }));
            renderLists();
            renderPlayerPanel();
            return;
          }
        } catch (_) {}
      }
      console.error("Failed to fetch songs:", err);
    }
  }

  function managePolling() {
    const hasProcessing = state.songs.some((s) => s.status === "processing");
    if (hasProcessing && !state.pollTimer) {
      state.pollTimer = setInterval(fetchSongs, 1500);
    } else if (!hasProcessing && state.pollTimer) {
      clearInterval(state.pollTimer);
      state.pollTimer = null;
    }
  }

  function stopPlayback() {
    musicAudio.pause();
    vocalsAudio.pause();
    state.isPlaying = false;
    renderPlayerPanel();
    renderLists();
  }

  function loadAudioStems(songId, autoplay = true) {
    const localOut = state.localOutputs[songId];
    if (localOut) {
      state.audioLoadedForId = songId;
      musicAudio.src = localOut.musicUrl;
      vocalsAudio.src = localOut.vocalsUrl;
      musicAudio.load();
      vocalsAudio.load();
      updateMixerUI();
      playerCurrentTime.textContent = "0:00";
      playerDuration.textContent = "0:00";
      playerSeekBar.value = "0";
      paintSliderTrack(playerSeekBar, 0);
      if (autoplay) playSynchronized();
      return;
    }

    const bust = Date.now();
    state.audioLoadedForId = songId;
    musicAudio.src = apiUrl(`/api/songs/${encodeURIComponent(songId)}/stem/music?t=${bust}`);
    vocalsAudio.src = apiUrl(`/api/songs/${encodeURIComponent(songId)}/stem/vocals?t=${bust}`);
    musicAudio.load();
    vocalsAudio.load();
    updateMixerUI();
    playerCurrentTime.textContent = "0:00";
    playerDuration.textContent = "0:00";
    playerSeekBar.value = "0";
    paintSliderTrack(playerSeekBar, 0);

    if (autoplay) {
      playSynchronized();
    }
  }

  async function playSynchronized() {
    try {
      updateMixerUI();
      vocalsAudio.currentTime = musicAudio.currentTime || 0;
      await Promise.all([
        musicAudio.play(),
        vocalsAudio.play().catch(() => {
          // Vocals stem may still be absent in rare fallback cases
        }),
      ]);
      state.isPlaying = true;
    } catch (err) {
      console.warn("Playback start failed:", err);
      showToast("Tap Play Preview again to start audio playback.");
      state.isPlaying = false;
    }
    renderPlayerPanel();
    renderLists();
  }

  async function handlePreview(songId) {
    const song = getSongById(songId);
    if (!song || song.status !== "ready") return;

    if (state.activeSongId === songId && state.audioLoadedForId === songId) {
      if (state.isPlaying) {
        stopPlayback();
      } else {
        await playSynchronized();
      }
      return;
    }

    state.activeSongId = songId;
    // Reset to classic karaoke default (Vocals 0%, Music 100%)
    state.vocalsPct = 0;
    state.musicPct = 100;
    updateMixerUI();
    renderPlayerPanel();
    renderLists();
    loadAudioStems(songId, true);
  }

  function safeMp3Filename(title, suffix) {
    const base = String(title || "track")
      .replace(/\.(mp3|wav|m4a|flac|ogg|aac)$/i, "")
      .replace(/[<>:"/\\|?*]+/g, "")
      .trim() || "track";
    return `${base} (${suffix}).mp3`;
  }

  async function runBrowserVocalRemoval(song, localFile = null) {
    if (!window.RemoveVocalEngine) {
      showToast("Audio processor not loaded. Please refresh the page.");
      return;
    }
    if (song.status === "processing") return;

    song.status = "processing";
    song.progress = 2;
    song.error = null;
    song.stage = "Downloading track...";
    state.activeSongId = song.id;
    state.isPlaying = false;
    state.vocalsPct = 0;
    state.musicPct = 100;
    updateMixerUI();
    renderLists();
    renderPlayerPanel();

    let lastRenderAt = 0;
    try {
      const result = await window.RemoveVocalEngine.processTrack({
        song,
        localFile,
        onProgress: (pct, stage) => {
          song.progress = pct;
          song.stage = stage || "Removing Vocals / குரல் நீக்கப்படுகிறது...";
          const now = performance.now();
          if (now - lastRenderAt > 90 || pct >= 100) {
            lastRenderAt = now;
            renderLists();
            renderPlayerPanel();
          }
        },
      });

      // Revoke old URLs if re-processed
      const old = state.localOutputs[song.id];
      if (old) {
        try {
          URL.revokeObjectURL(old.musicUrl);
          URL.revokeObjectURL(old.vocalsUrl);
          URL.revokeObjectURL(old.karaokeUrl);
        } catch (_) {}
      }

      state.localOutputs[song.id] = result;
      song.status = "ready";
      song.progress = 100;
      song.duration = result.duration;
      song.size_mb = result.sourceSizeMB || song.size_mb;
      song.output_size_mb = result.outputSizeMB;
      song.completed_at = Date.now() / 1000;
      song.error = null;

      renderLists();
      renderPlayerPanel();
      if (state.activeSongId === song.id) {
        loadAudioStems(song.id, false);
      }
      showToast(
        result.isNearMono
          ? `${song.display_title || song.title} ready! (Near-mono track: light vocal reduction applied)`
          : `${song.display_title || song.title} is ready (320kbps MP3)!`,
        4000
      );
    } catch (err) {
      console.error("Browser vocal removal failed:", err);
      song.status = "failed";
      song.progress = 0;
      song.error = err?.message || "Vocal removal failed.";
      renderLists();
      renderPlayerPanel();
      showToast(song.error, 4800);
    }
  }

  async function handleProcessSong(songId) {
    const song = getSongById(songId);
    if (!song) return;

    if (state.staticMode) {
      await runBrowserVocalRemoval(song, song.localFileObj || null);
      return;
    }

    if (!song.has_source) {
      // Friendly shortcut: prompt user to pick a local MP3/WAV right away
      state.pendingUploadSongId = songId;
      state.pendingUploadAutoProcess = true;
      showToast("Select an MP3/WAV file for this track to remove vocals.", 3500);
      localAudioInput.value = "";
      localAudioInput.click();
      return;
    }

    try {
      const res = await fetch(apiUrl(`/api/songs/${encodeURIComponent(songId)}/process`), {
        method: "POST",
      });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.detail || "Could not start vocal removal.", 4500);
        return;
      }

      // Show bottom player panel while processing (matches spec)
      state.activeSongId = songId;
      state.isPlaying = false;
      state.vocalsPct = 0;
      state.musicPct = 100;
      updateMixerUI();
      await fetchSongs();
    } catch (err) {
      console.error("Process request failed:", err);
      showToast("Network error while starting vocal removal.");
    }
  }

  async function triggerDownload(songId, vocals = 0, music = 100) {
    const localOut = state.localOutputs[songId];
    const song = getSongById(songId);
    if (localOut && song) {
      const label = vocals === 0 && music === 100
        ? "Karaoke 320kbps"
        : `Mix V${vocals}-M${music} 320kbps`;
      const filename = safeMp3Filename(song.title, label);
      let blobUrl = localOut.karaokeUrl;
      let shouldRevoke = false;
      try {
        if (!(vocals === 0 && music === 100)) {
          showToast(`Preparing custom mix (V:${vocals}% / M:${music}%)...`);
          const mixedBlob = await window.RemoveVocalEngine.exportCustomMixMp3(localOut, vocals, music);
          blobUrl = URL.createObjectURL(mixedBlob);
          shouldRevoke = true;
        } else {
          showToast("Downloading Karaoke MP3 (320kbps)...");
        }
        const a = document.createElement("a");
        a.href = blobUrl;
        a.download = filename;
        document.body.appendChild(a);
        a.click();
        a.remove();
        if (shouldRevoke) setTimeout(() => URL.revokeObjectURL(blobUrl), 5000);
      } catch (err) {
        console.error("Download failed:", err);
        showToast(err?.message || "Could not export MP3.");
      }
      return;
    }

    const url = apiUrl(`/api/songs/${encodeURIComponent(songId)}/download?vocals=${vocals}&music=${music}`);
    const a = document.createElement("a");
    a.href = url;
    a.rel = "noopener";
    document.body.appendChild(a);
    a.click();
    a.remove();
    showToast(
      vocals === 0 && music === 100
        ? "Downloading Karaoke MP3 (320kbps)..."
        : `Preparing custom mix (V:${vocals}% / M:${music}%)...`
    );
  }

  async function handleDeleteOutputs(songId) {
    if (state.staticMode) {
      const localOut = state.localOutputs[songId];
      if (localOut) {
        try {
          URL.revokeObjectURL(localOut.musicUrl);
          URL.revokeObjectURL(localOut.vocalsUrl);
          URL.revokeObjectURL(localOut.karaokeUrl);
        } catch (_) {}
        delete state.localOutputs[songId];
      }
      const song = getSongById(songId);
      if (song) {
        song.status = "default";
        song.progress = 0;
        song.output_size_mb = "";
      }
      if (state.activeSongId === songId) {
        stopPlayback();
        state.activeSongId = null;
        state.audioLoadedForId = null;
        musicAudio.removeAttribute("src");
        vocalsAudio.removeAttribute("src");
      }
      showToast("Karaoke output deleted.");
      renderLists();
      renderPlayerPanel();
      return;
    }

    try {
      const res = await fetch(apiUrl(`/api/songs/${encodeURIComponent(songId)}/outputs`), {
        method: "DELETE",
      });
      if (!res.ok) throw new Error("Delete failed");
      if (state.activeSongId === songId) {
        stopPlayback();
        state.activeSongId = null;
        state.audioLoadedForId = null;
        musicAudio.removeAttribute("src");
        vocalsAudio.removeAttribute("src");
      }
      showToast("Karaoke output deleted.");
      await fetchSongs();
    } catch (err) {
      console.error(err);
      showToast("Could not delete output files.");
    }
  }

  function openActionMenu(songId) {
    const song = getSongById(songId);
    if (!song) return;
    state.menuSongId = songId;
    actionSheetTitle.textContent = song.title;
    actionDeleteOutputs.classList.toggle("hidden", song.status !== "ready");
    menuBackdrop.classList.remove("hidden");
  }

  function closeActionMenu() {
    menuBackdrop.classList.add("hidden");
    state.menuSongId = null;
  }

  async function uploadLocalFile(songId, file, autoProcess) {
    if (state.staticMode) {
      const song = getSongById(songId);
      if (!song) return;
      if (autoProcess) {
        await runBrowserVocalRemoval(song, file);
      } else {
        song.localFileObj = file;
        song.has_source = true;
        song.size_mb = window.RemoveVocalEngine
          ? window.RemoveVocalEngine.formatSizeMB(file.size)
          : song.size_mb;
        renderLists();
        showToast("Audio attached. Tap Remove Vocal to process.");
      }
      return;
    }

    const formData = new FormData();
    formData.append("file", file);
    const url = apiUrl(`/api/songs/${encodeURIComponent(songId)}/upload?auto_process=${autoProcess ? "true" : "false"}`);
    try {
      showToast(`Uploading ${file.name}...`);
      const res = await fetch(url, { method: "POST", body: formData });
      const data = await res.json().catch(() => ({}));
      if (!res.ok) {
        showToast(data.detail || "Upload failed.", 4200);
        return;
      }
      if (autoProcess) {
        state.activeSongId = songId;
        state.isPlaying = false;
        state.vocalsPct = 0;
        state.musicPct = 100;
        updateMixerUI();
      } else {
        showToast("Audio attached. Tap Remove Vocal to process.");
      }
      await fetchSongs();
    } catch (err) {
      console.error("Upload failed:", err);
      showToast("Upload failed. Check backend connection.");
    }
  }

  // Event Listeners
  searchInput.addEventListener("input", () => {
    state.searchQuery = searchInput.value;
    state.visibleLimit = 40;
    clearSearchBtn.classList.toggle("hidden", !state.searchQuery);
    renderLists();
    contentArea.scrollTop = 0;
  });

  clearSearchBtn.addEventListener("click", () => {
    searchInput.value = "";
    state.searchQuery = "";
    state.visibleLimit = 40;
    clearSearchBtn.classList.add("hidden");
    renderLists();
    contentArea.scrollTop = 0;
    searchInput.focus();
  });

  contentArea.addEventListener("scroll", () => {
    if (state.activeTab !== "songs") return;
    if (contentArea.scrollTop + contentArea.clientHeight >= contentArea.scrollHeight - 240) {
      const total = filteredSongs(state.songs).length;
      if (state.visibleLimit < total) {
        state.visibleLimit += 40;
        renderLists();
      }
    }
  });

  navTabs.forEach((tabBtn) => {
    tabBtn.addEventListener("click", () => {
      const target = tabBtn.dataset.tab;
      state.activeTab = target;
      navTabs.forEach((b) => {
        const isActive = b.dataset.tab === target;
        b.classList.toggle("active", isActive);
        if (isActive) {
          b.setAttribute("aria-current", "page");
        } else {
          b.removeAttribute("aria-current");
        }
      });
      songsView.classList.toggle("active", target === "songs");
      downloadsView.classList.toggle("active", target === "downloads");
    });
  });

  function onCardClick(event) {
    const btn = event.target.closest("button[data-action]");
    if (!btn) return;
    const action = btn.dataset.action;
    if (action === "load-more") {
      state.visibleLimit += 60;
      renderLists();
      return;
    }
    const id = btn.dataset.id;
    if (!id) return;

    if (action === "process") handleProcessSong(id);
    else if (action === "preview") handlePreview(id);
    else if (action === "download") triggerDownload(id, 0, 100);
    else if (action === "delete") handleDeleteOutputs(id);
    else if (action === "menu") openActionMenu(id);
  }

  songsList.addEventListener("click", onCardClick);
  downloadsList.addEventListener("click", onCardClick);

  // Player controls
  playerPlayPauseBtn.addEventListener("click", () => {
    if (!state.activeSongId) return;
    handlePreview(state.activeSongId);
  });

  playerCloseBtn.addEventListener("click", () => {
    stopPlayback();
    state.activeSongId = null;
    playerPanel.classList.add("hidden");
    renderLists();
  });

  playerDownloadBtn.addEventListener("click", () => {
    if (!state.activeSongId) return;
    triggerDownload(state.activeSongId, state.vocalsPct, state.musicPct);
  });

  vocalsSlider.addEventListener("input", () => {
    state.vocalsPct = Number(vocalsSlider.value);
    if (state.vocalsPct > 0) state.lastVocalsPct = state.vocalsPct;
    updateMixerUI();
  });

  musicSlider.addEventListener("input", () => {
    state.musicPct = Number(musicSlider.value);
    if (state.musicPct > 0) state.lastMusicPct = state.musicPct;
    updateMixerUI();
  });

  vocalsMuteBtn.addEventListener("click", () => {
    if (state.vocalsPct > 0) {
      state.lastVocalsPct = state.vocalsPct;
      state.vocalsPct = 0;
    } else {
      state.vocalsPct = state.lastVocalsPct || 50;
    }
    updateMixerUI();
  });

  musicMuteBtn.addEventListener("click", () => {
    if (state.musicPct > 0) {
      state.lastMusicPct = state.musicPct;
      state.musicPct = 0;
    } else {
      state.musicPct = state.lastMusicPct || 100;
    }
    updateMixerUI();
  });

  // Synchronized Audio Events
  musicAudio.addEventListener("loadedmetadata", () => {
    if (Number.isFinite(musicAudio.duration)) {
      playerDuration.textContent = formatTime(musicAudio.duration);
    }
  });

  musicAudio.addEventListener("timeupdate", () => {
    if (state.isSeeking || !Number.isFinite(musicAudio.duration) || musicAudio.duration <= 0) return;
    const pct = (musicAudio.currentTime / musicAudio.duration) * 100;
    playerSeekBar.value = String(pct);
    paintSliderTrack(playerSeekBar, pct);
    playerCurrentTime.textContent = formatTime(musicAudio.currentTime);
    playerDuration.textContent = formatTime(musicAudio.duration);

    // Keep vocals stem tightly in sync with music stem
    if (
      state.isPlaying &&
      vocalsAudio.readyState >= 1 &&
      Math.abs(vocalsAudio.currentTime - musicAudio.currentTime) > 0.08
    ) {
      try {
        vocalsAudio.currentTime = musicAudio.currentTime;
      } catch (_) {}
    }
  });

  musicAudio.addEventListener("ended", () => {
    stopPlayback();
    musicAudio.currentTime = 0;
    vocalsAudio.currentTime = 0;
  });

  playerSeekBar.addEventListener("input", () => {
    state.isSeeking = true;
    const pct = Number(playerSeekBar.value);
    paintSliderTrack(playerSeekBar, pct);
    if (Number.isFinite(musicAudio.duration) && musicAudio.duration > 0) {
      playerCurrentTime.textContent = formatTime((pct / 100) * musicAudio.duration);
    }
  });

  playerSeekBar.addEventListener("change", () => {
    if (Number.isFinite(musicAudio.duration) && musicAudio.duration > 0) {
      const targetTime = (Number(playerSeekBar.value) / 100) * musicAudio.duration;
      musicAudio.currentTime = targetTime;
      try {
        vocalsAudio.currentTime = targetTime;
      } catch (_) {}
    }
    state.isSeeking = false;
  });

  // Action Sheet events
  actionCancel.addEventListener("click", closeActionMenu);
  menuBackdrop.addEventListener("click", (e) => {
    if (e.target === menuBackdrop) closeActionMenu();
  });

  actionUploadAndProcess.addEventListener("click", () => {
    if (!state.menuSongId) return;
    state.pendingUploadSongId = state.menuSongId;
    state.pendingUploadAutoProcess = true;
    closeActionMenu();
    localAudioInput.value = "";
    localAudioInput.click();
  });

  actionUploadOnly.addEventListener("click", () => {
    if (!state.menuSongId) return;
    state.pendingUploadSongId = state.menuSongId;
    state.pendingUploadAutoProcess = false;
    closeActionMenu();
    localAudioInput.value = "";
    localAudioInput.click();
  });

  actionDeleteOutputs.addEventListener("click", () => {
    const id = state.menuSongId;
    closeActionMenu();
    if (id) handleDeleteOutputs(id);
  });

  localAudioInput.addEventListener("change", async () => {
    const file = localAudioInput.files && localAudioInput.files[0];
    const songId = state.pendingUploadSongId;
    const autoProcess = state.pendingUploadAutoProcess;
    state.pendingUploadSongId = null;
    state.pendingUploadAutoProcess = false;
    if (!file || !songId) return;
    await uploadLocalFile(songId, file, autoProcess);
  });

  // Register Service Worker for PWA installability
  if ("serviceWorker" in navigator) {
    window.addEventListener("load", () => {
      navigator.serviceWorker.register("/sw.js").catch(() => {});
    });
  }

  // Initial Boot
  updateMixerUI();
  fetchSongs();
})();
