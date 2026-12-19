/* In-browser stereo vocal-band remover + 320kbps MP3 encoder (lamejs).
 * Used automatically when no external Demucs FastAPI backend is connected
 * (e.g., standalone Vercel deployment).
 */
(() => {
  "use strict";

  function yieldToUI() {
    return new Promise((resolve) => setTimeout(resolve, 0));
  }

  function formatDuration(sec) {
    const total = Math.max(0, Math.round(sec || 0));
    const m = Math.floor(total / 60);
    const s = total % 60;
    return `${m}:${String(s).padStart(2, "0")}`;
  }

  function formatSizeMB(bytes) {
    return `${(Math.max(0, bytes || 0) / (1024 * 1024)).toFixed(1)} MB`;
  }

  // First-order / Biquad low-pass filter coefficients (RBJ cookbook)
  function calcLowPassCoeffs(sampleRate, cutoffHz, q = 0.7071) {
    const w0 = (2 * Math.PI * cutoffHz) / sampleRate;
    const cosW0 = Math.cos(w0);
    const sinW0 = Math.sin(w0);
    const alpha = sinW0 / (2 * q);
    const a0 = 1 + alpha;
    return {
      b0: ((1 - cosW0) / 2) / a0,
      b1: (1 - cosW0) / a0,
      b2: ((1 - cosW0) / 2) / a0,
      a1: (-2 * cosW0) / a0,
      a2: (1 - alpha) / a0,
    };
  }

  function createBiquadState() {
    return { x1: 0, x2: 0, y1: 0, y2: 0 };
  }

  function runBiquad(sample, c, s) {
    const y = c.b0 * sample + c.b1 * s.x1 + c.b2 * s.x2 - c.a1 * s.y1 - c.a2 * s.y2;
    s.x2 = s.x1;
    s.x1 = sample;
    s.y2 = s.y1;
    s.y1 = y;
    return y;
  }

  function clampInt16(val) {
    const clamped = Math.max(-1, Math.min(1, val));
    return clamped < 0 ? Math.round(clamped * 32768) : Math.round(clamped * 32767);
  }

  function buildWavBlob(leftFloat, rightFloat, sampleRate) {
    const numSamples = leftFloat.length;
    const numChannels = 2;
    const bytesPerSample = 2;
    const dataSize = numSamples * numChannels * bytesPerSample;
    const buffer = new ArrayBuffer(44 + dataSize);
    const view = new DataView(buffer);

    function writeStr(offset, str) {
      for (let i = 0; i < str.length; i++) view.setUint8(offset + i, str.charCodeAt(i));
    }

    writeStr(0, "RIFF");
    view.setUint32(4, 36 + dataSize, true);
    writeStr(8, "WAVE");
    writeStr(12, "fmt ");
    view.setUint32(16, 16, true);
    view.setUint16(20, 1, true); // PCM
    view.setUint16(22, numChannels, true);
    view.setUint32(24, sampleRate, true);
    view.setUint32(28, sampleRate * numChannels * bytesPerSample, true);
    view.setUint16(32, numChannels * bytesPerSample, true);
    view.setUint16(34, 16, true);
    writeStr(36, "data");
    view.setUint32(40, dataSize, true);

    let offset = 44;
    for (let i = 0; i < numSamples; i++) {
      view.setInt16(offset, clampInt16(leftFloat[i]), true);
      view.setInt16(offset + 2, clampInt16(rightFloat[i]), true);
      offset += 4;
    }

    return new Blob([buffer], { type: "audio/wav" });
  }

  async function encodeStereoMp3(leftFloat, rightFloat, sampleRate, bitrateKbps, onProgress) {
    if (!window.lamejs || !window.lamejs.Mp3Encoder) {
      throw new Error("MP3 encoder failed to load. Please refresh the page.");
    }

    const encoder = new window.lamejs.Mp3Encoder(2, sampleRate, bitrateKbps);
    const mp3Chunks = [];
    const blockSize = 1152;
    const totalSamples = leftFloat.length;
    const leftInt = new Int16Array(blockSize);
    const rightInt = new Int16Array(blockSize);

    let lastYield = performance.now();
    for (let i = 0; i < totalSamples; i += blockSize) {
      const len = Math.min(blockSize, totalSamples - i);
      for (let j = 0; j < len; j++) {
        leftInt[j] = clampInt16(leftFloat[i + j]);
        rightInt[j] = clampInt16(rightFloat[i + j]);
      }
      const lSlice = len === blockSize ? leftInt : leftInt.subarray(0, len);
      const rSlice = len === blockSize ? rightInt : rightInt.subarray(0, len);
      const buf = encoder.encodeBuffer(lSlice, rSlice);
      if (buf && buf.length > 0) mp3Chunks.push(buf);

      if (performance.now() - lastYield > 55) {
        if (onProgress) onProgress(Math.min(100, Math.round((i / totalSamples) * 100)));
        await yieldToUI();
        lastYield = performance.now();
      }
    }

    const tail = encoder.flush();
    if (tail && tail.length > 0) mp3Chunks.push(tail);
    if (onProgress) onProgress(100);

    return new Blob(mp3Chunks, { type: "audio/mpeg" });
  }

  async function fetchAudioBytes(url, onProgress) {
    const res = await fetch(url, { cache: "no-store" });
    if (!res.ok) {
      let msg = `Failed to download audio (HTTP ${res.status}).`;
      try {
        const errJson = await res.json();
        if (errJson?.error) msg = errJson.error;
      } catch (_) {}
      throw new Error(msg);
    }

    const totalBytes = Number(res.headers.get("content-length") || 0);
    if (!res.body || !res.body.getReader) {
      const ab = await res.arrayBuffer();
      if (onProgress) onProgress(100, ab.byteLength);
      return ab;
    }

    const reader = res.body.getReader();
    const chunks = [];
    let received = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      chunks.push(value);
      received += value.byteLength;
      if (onProgress && totalBytes > 0) {
        onProgress(Math.min(100, Math.round((received / totalBytes) * 100)), totalBytes);
      }
    }

    const combined = new Uint8Array(received);
    let offset = 0;
    for (const chunk of chunks) {
      combined.set(chunk, offset);
      offset += chunk.byteLength;
    }
    if (onProgress) onProgress(100, received);
    return combined.buffer;
  }

  async function separateVocalsFromBuffer(audioBuffer, onProgress) {
    const sampleRate = audioBuffer.sampleRate;
    const length = audioBuffer.length;
    const channels = audioBuffer.numberOfChannels;

    const srcL = audioBuffer.getChannelData(0);
    const srcR = channels > 1 ? audioBuffer.getChannelData(1) : audioBuffer.getChannelData(0);

    // Measure stereo side energy to pick optimal suppression depth
    let sumMidSq = 0;
    let sumSideSq = 0;
    const step = Math.max(1, Math.floor(length / 40000));
    for (let i = 0; i < length; i += step) {
      const m = 0.5 * (srcL[i] + srcR[i]);
      const s = 0.5 * (srcL[i] - srcR[i]);
      sumMidSq += m * m;
      sumSideSq += s * s;
    }
    const rmsMid = Math.sqrt(sumMidSq) || 1e-6;
    const rmsSide = Math.sqrt(sumSideSq);
    const sideRatio = rmsSide / rmsMid;
    const isNearMono = channels === 1 || sideRatio < 0.05;

    // Preserve bass (< 180 Hz) & high air (> 8500 Hz); cancel center vocals in 180..8500 Hz
    const lpBass = calcLowPassCoeffs(sampleRate, 180);
    const lpAir = calcLowPassCoeffs(sampleRate, 8500);
    const stMidBass = createBiquadState();
    const stMidAir = createBiquadState();

    const musicL = new Float32Array(length);
    const musicR = new Float32Array(length);
    const vocalL = new Float32Array(length);
    const vocalR = new Float32Array(length);

    const vocalCancelStrength = isNearMono ? 0.52 : 0.96;
    const sideBoost = isNearMono ? 1.0 : Math.min(1.55, Math.max(1.08, 0.42 / Math.max(sideRatio, 0.2)));

    let peakMusic = 0.001;
    let peakVocal = 0.001;
    let lastYield = performance.now();

    for (let i = 0; i < length; i++) {
      const l = srcL[i];
      const r = srcR[i];
      const mid = 0.5 * (l + r);
      const side = 0.5 * (l - r);

      // Isolate the vocal band (180 Hz to 8500 Hz) from the center channel
      const midBass = runBiquad(mid, lpBass, stMidBass);
      const midUpToAir = runBiquad(mid, lpAir, stMidAir);
      const midVocalBand = midUpToAir - midBass;

      const removedVocal = midVocalBand * vocalCancelStrength;
      const keptMid = mid - removedVocal;
      const boostedSide = side * sideBoost;

      const mL = keptMid + boostedSide;
      const mR = keptMid - boostedSide;
      musicL[i] = mL;
      musicR[i] = mR;
      vocalL[i] = removedVocal;
      vocalR[i] = removedVocal;

      const absM = Math.max(Math.abs(mL), Math.abs(mR));
      if (absM > peakMusic) peakMusic = absM;
      const absV = Math.abs(removedVocal);
      if (absV > peakVocal) peakVocal = absV;

      if ((i & 8191) === 0 && performance.now() - lastYield > 50) {
        if (onProgress) onProgress(Math.min(100, Math.round((i / length) * 100)));
        await yieldToUI();
        lastYield = performance.now();
      }
    }

    // Gentle peak protection without crushing dynamic range
    if (peakMusic > 0.96) {
      const gain = 0.94 / peakMusic;
      for (let i = 0; i < length; i++) {
        musicL[i] *= gain;
        musicR[i] *= gain;
      }
    }
    if (peakVocal > 0.96) {
      const gain = 0.94 / peakVocal;
      for (let i = 0; i < length; i++) {
        vocalL[i] *= gain;
        vocalR[i] *= gain;
      }
    }

    if (onProgress) onProgress(100);
    return { musicL, musicR, vocalL, vocalR, sampleRate, duration: audioBuffer.duration, isNearMono };
  }

  async function processTrack({ song, localFile = null, onProgress }) {
    const report = (pct, stage) => {
      if (onProgress) onProgress(Math.max(0, Math.min(100, Math.round(pct))), stage);
    };

    let arrayBuffer;
    let sourceSizeBytes = 0;
    if (localFile) {
      report(10, "Reading local audio file...");
      arrayBuffer = await localFile.arrayBuffer();
      sourceSizeBytes = arrayBuffer.byteLength;
      report(32, "Decoding audio...");
    } else if (song.drive_file_id) {
      report(4, "Downloading track from Google Drive...");
      const proxyUrl = `/api/gdrive-audio?id=${encodeURIComponent(song.drive_file_id)}`;
      arrayBuffer = await fetchAudioBytes(proxyUrl, (dlPct, total) => {
        sourceSizeBytes = total || sourceSizeBytes;
        report(4 + dlPct * 0.28, "Downloading track from Google Drive...");
      });
      report(34, "Decoding audio...");
    } else {
      throw new Error("No Google Drive file ID or local audio file is attached to this track.");
    }

    await yieldToUI();
    const AudioCtx = window.AudioContext || window.webkitAudioContext;
    if (!AudioCtx) throw new Error("Your browser does not support Web Audio processing.");
    const ctx = new AudioCtx();
    let decoded;
    try {
      decoded = await ctx.decodeAudioData(arrayBuffer.slice(0));
    } finally {
      if (ctx.close) ctx.close().catch(() => {});
    }

    report(42, "Removing Vocals / குரல் நீக்கப்படுகிறது...");
    const stems = await separateVocalsFromBuffer(decoded, (sepPct) => {
      report(42 + sepPct * 0.30, "Removing Vocals / குரல் நீக்கப்படுகிறது...");
    });

    report(73, "Encoding karaoke MP3 (320kbps)...");
    const karaokeMp3Blob = await encodeStereoMp3(
      stems.musicL,
      stems.musicR,
      stems.sampleRate,
      320,
      (encPct) => report(73 + encPct * 0.24, "Encoding karaoke MP3 (320kbps)...")
    );

    report(98, "Preparing preview mixer...");
    await yieldToUI();
    const musicWavBlob = buildWavBlob(stems.musicL, stems.musicR, stems.sampleRate);
    const vocalWavBlob = buildWavBlob(stems.vocalL, stems.vocalR, stems.sampleRate);

    const musicUrl = URL.createObjectURL(musicWavBlob);
    const vocalsUrl = URL.createObjectURL(vocalWavBlob);
    const karaokeUrl = URL.createObjectURL(karaokeMp3Blob);

    report(100, "Ready / தயார்");

    return {
      musicUrl,
      vocalsUrl,
      karaokeUrl,
      karaokeMp3Blob,
      musicL: stems.musicL,
      musicR: stems.musicR,
      vocalL: stems.vocalL,
      vocalR: stems.vocalR,
      sampleRate: stems.sampleRate,
      durationSeconds: stems.duration,
      duration: formatDuration(stems.duration),
      sourceSizeMB: sourceSizeBytes > 0 ? formatSizeMB(sourceSizeBytes) : "",
      outputSizeMB: formatSizeMB(karaokeMp3Blob.size),
      isNearMono: stems.isNearMono,
    };
  }

  async function exportCustomMixMp3(entry, vocalsPct, musicPct, onProgress) {
    if (vocalsPct === 0 && musicPct === 100 && entry.karaokeMp3Blob) {
      return entry.karaokeMp3Blob;
    }
    const vGain = Math.max(0, Math.min(100, vocalsPct)) / 100;
    const mGain = Math.max(0, Math.min(100, musicPct)) / 100;
    const len = entry.musicL.length;
    const mixL = new Float32Array(len);
    const mixR = new Float32Array(len);

    for (let i = 0; i < len; i++) {
      let l = entry.musicL[i] * mGain + entry.vocalL[i] * vGain;
      let r = entry.musicR[i] * mGain + entry.vocalR[i] * vGain;
      if (l > 0.98) l = 0.98; else if (l < -0.98) l = -0.98;
      if (r > 0.98) r = 0.98; else if (r < -0.98) r = -0.98;
      mixL[i] = l;
      mixR[i] = r;
    }

    return encodeStereoMp3(mixL, mixR, entry.sampleRate, 320, onProgress);
  }

  window.RemoveVocalEngine = {
    processTrack,
    exportCustomMixMp3,
    formatDuration,
    formatSizeMB,
  };
})();
