import { spawn, type ChildProcess } from 'node:child_process';
import type { WebSocket } from 'ws';

const SAMPLE_RATE = 32000;
const FFT_SIZE = 1024; // 31.25 Hz bin resolution across 0..16 kHz
const HOP_SIZE = 512; // 16 ms hop (~62.5 frames/sec)
const BYTES_PER_SAMPLE = 2; // s16le mono
const NUM_BANDS = 7;

// 7-band Alpine VFD frequency edges (Hz) centered on 63, 160, 400, 1K, 2.5K, 6.3K, 16K
const BAND_EDGES_HZ: Array<[number, number]> = [
  [31, 100],
  [100, 250],
  [250, 630],
  [630, 1600],
  [1600, 4000],
  [4000, 10000],
  [10000, 16000],
];

// Gentle perceptual weighting so bass doesn't pin while high air stays visible
const BAND_GAIN = [0.78, 0.88, 1.0, 1.12, 1.24, 1.38, 1.55];

const FLOOR_DB = -54;
const CEIL_DB = -4;

// Precompute Hann window and bit-reversal table once at module load
const HANN_WINDOW = new Float32Array(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  HANN_WINDOW[i] = 0.5 * (1 - Math.cos((2 * Math.PI * i) / (FFT_SIZE - 1)));
}

const BIT_REVERSE = new Uint16Array(FFT_SIZE);
const LOG_N = Math.log2(FFT_SIZE);
for (let i = 0; i < FFT_SIZE; i++) {
  let rev = 0;
  let x = i;
  for (let b = 0; b < LOG_N; b++) {
    rev = (rev << 1) | (x & 1);
    x >>= 1;
  }
  BIT_REVERSE[i] = rev;
}

const BAND_BIN_RANGES: Array<[number, number]> = BAND_EDGES_HZ.map(([lo, hi]) => {
  const minBin = Math.max(1, Math.floor((lo * FFT_SIZE) / SAMPLE_RATE));
  const maxBin = Math.min(FFT_SIZE / 2 - 1, Math.max(minBin, Math.ceil((hi * FFT_SIZE) / SAMPLE_RATE)));
  return [minBin, maxBin];
});

function computeFftMagnitudes(
  pcmRing: Float32Array,
  real: Float32Array,
  imag: Float32Array
): void {
  for (let i = 0; i < FFT_SIZE; i++) {
    real[BIT_REVERSE[i]] = pcmRing[i] * HANN_WINDOW[i];
    imag[BIT_REVERSE[i]] = 0;
  }

  for (let size = 2; size <= FFT_SIZE; size <<= 1) {
    const half = size >> 1;
    const angleStep = (-2 * Math.PI) / size;
    const wStepR = Math.cos(angleStep);
    const wStepI = Math.sin(angleStep);

    for (let start = 0; start < FFT_SIZE; start += size) {
      let wr = 1;
      let wi = 0;
      for (let k = 0; k < half; k++) {
        const evenIdx = start + k;
        const oddIdx = evenIdx + half;
        const tr = wr * real[oddIdx] - wi * imag[oddIdx];
        const ti = wr * imag[oddIdx] + wi * real[oddIdx];
        real[oddIdx] = real[evenIdx] - tr;
        imag[oddIdx] = imag[evenIdx] - ti;
        real[evenIdx] += tr;
        imag[evenIdx] += ti;
        const nextWr = wr * wStepR - wi * wStepI;
        wi = wr * wStepI + wi * wStepR;
        wr = nextWr;
      }
    }
  }
}

export class SpectrumAnalyzer {
  private enabled = false;
  private active = false;
  private clients = new Set<WebSocket>();
  private child: ChildProcess | null = null;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;
  private retryDelayMs = 5000;
  private lastSignalAt = 0;
  private autoGainFloor = 0.25;

  // Reusable DSP scratch buffers (zero per-frame heap allocations)
  private pcmRing = new Float32Array(FFT_SIZE);
  private fftReal = new Float32Array(FFT_SIZE);
  private fftImag = new Float32Array(FFT_SIZE);
  private frameOut = Buffer.allocUnsafe(NUM_BANDS);
  private byteCarry: Buffer = Buffer.alloc(0);
  private hopFill = 0;

  public getStatus(): { enabled: boolean; active: boolean } {
    return { enabled: this.enabled, active: this.active };
  }

  public setEnabled(nextEnabled: boolean): void {
    if (this.enabled === nextEnabled) return;
    this.enabled = nextEnabled;
    this.retryDelayMs = 5000;
    if (nextEnabled) {
      this.ensureCapture();
    } else {
      this.stopCapture();
    }
    this.broadcastStatus();
  }

  public addClient(ws: WebSocket): void {
    this.clients.add(ws);
    this.sendStatus(ws);
    ws.on('close', () => {
      this.removeClient(ws);
    });
    ws.on('error', () => {
      this.removeClient(ws);
    });
    if (this.enabled) {
      this.ensureCapture();
    }
  }

  public removeClient(ws: WebSocket): void {
    this.clients.delete(ws);
    if (this.clients.size === 0) {
      // Stop parec immediately when nobody is watching to save Pi CPU
      this.stopCapture();
    }
  }

  public shutdown(): void {
    this.enabled = false;
    this.stopCapture();
    for (const ws of this.clients) {
      try {
        ws.close(1001, 'Server shutting down');
      } catch {
        // Ignore close errors
      }
    }
    this.clients.clear();
  }

  private sendStatus(ws: WebSocket): void {
    if (ws.readyState !== 1) return;
    try {
      ws.send(JSON.stringify({ type: 'status', enabled: this.enabled, active: this.active }));
    } catch {
      // Ignore send errors
    }
  }

  private broadcastStatus(): void {
    const payload = JSON.stringify({ type: 'status', enabled: this.enabled, active: this.active });
    for (const ws of this.clients) {
      if (ws.readyState === 1) {
        try {
          ws.send(payload);
        } catch {
          // Ignore send errors
        }
      }
    }
  }

  private clearRetryTimer(): void {
    if (this.retryTimer) {
      clearTimeout(this.retryTimer);
      this.retryTimer = null;
    }
  }

  private scheduleRetry(): void {
    if (!this.enabled || this.clients.size === 0 || this.retryTimer) return;
    const delay = this.retryDelayMs;
    this.retryDelayMs = Math.min(30_000, this.retryDelayMs * 2);
    this.retryTimer = setTimeout(() => {
      this.retryTimer = null;
      this.ensureCapture();
    }, delay);
    this.retryTimer.unref?.();
  }

  private ensureCapture(): void {
    if (!this.enabled || this.clients.size === 0 || this.child) return;
    this.clearRetryTimer();
    this.byteCarry = Buffer.alloc(0);
    this.hopFill = 0;

    let proc: ChildProcess;
    try {
      proc = spawn(
        'parec',
        [
          '--format=s16le',
          '--channels=1',
          `--rate=${SAMPLE_RATE}`,
          '--latency-msec=25',
          '--device=@DEFAULT_MONITOR@',
        ],
        {
          stdio: ['ignore', 'pipe', 'ignore'],
          env: process.env,
        }
      );
    } catch {
      this.setActive(false);
      this.scheduleRetry();
      return;
    }

    this.child = proc;

    proc.stdout?.on('data', (chunk: Buffer) => {
      this.handlePcmChunk(chunk);
    });

    proc.on('error', () => {
      if (this.child === proc) {
        this.child = null;
      }
      this.setActive(false);
      this.scheduleRetry();
    });

    proc.on('exit', () => {
      if (this.child === proc) {
        this.child = null;
      }
      this.setActive(false);
      if (this.enabled && this.clients.size > 0) {
        this.scheduleRetry();
      }
    });
  }

  private stopCapture(): void {
    this.clearRetryTimer();
    const proc = this.child;
    this.child = null;
    if (proc) {
      proc.removeAllListeners('exit');
      proc.stdout?.removeAllListeners('data');
      try {
        proc.kill('SIGTERM');
        const forceKill = setTimeout(() => {
          if (!proc.killed) {
            try {
              proc.kill('SIGKILL');
            } catch {
              // Ignore
            }
          }
        }, 800);
        forceKill.unref?.();
      } catch {
        // Ignore kill error
      }
    }
    this.pcmRing.fill(0);
    this.byteCarry = Buffer.alloc(0);
    this.hopFill = 0;
    this.setActive(false);
  }

  private setActive(nextActive: boolean): void {
    if (this.active === nextActive) return;
    this.active = nextActive;
    this.broadcastStatus();
  }

  private handlePcmChunk(chunk: Buffer): void {
    if (!this.enabled || this.clients.size === 0) return;
    if (!this.active) {
      this.retryDelayMs = 5000;
      this.setActive(true);
    }

    const merged = this.byteCarry.length > 0 ? Buffer.concat([this.byteCarry, chunk]) : chunk;
    const usableLen = merged.length - (merged.length % BYTES_PER_SAMPLE);
    this.byteCarry = usableLen < merged.length ? merged.subarray(usableLen) : Buffer.alloc(0);

    for (let offset = 0; offset < usableLen; offset += BYTES_PER_SAMPLE) {
      const sample = merged.readInt16LE(offset) / 32768;
      // Slide ring by writing into the tail area
      const targetIdx = FFT_SIZE - HOP_SIZE + this.hopFill;
      this.pcmRing[targetIdx] = sample;
      this.hopFill++;

      if (this.hopFill >= HOP_SIZE) {
        this.processFrame();
        // Shift newest half down to keep a 50% overlapping FFT window
        this.pcmRing.copyWithin(0, HOP_SIZE);
        this.hopFill = 0;
      }
    }
  }

  private processFrame(): void {
    computeFftMagnitudes(this.pcmRing, this.fftReal, this.fftImag);

    const norm = 2 / FFT_SIZE;
    let peakEnergy = 0;
    let anySignal = false;

    for (let band = 0; band < NUM_BANDS; band++) {
      const [minBin, maxBin] = BAND_BIN_RANGES[band];
      let sumSq = 0;
      let peakBin = 0;
      let count = 0;

      for (let bin = minBin; bin <= maxBin; bin++) {
        const re = this.fftReal[bin];
        const im = this.fftImag[bin];
        const mag = Math.sqrt(re * re + im * im) * norm;
        sumSq += mag * mag;
        if (mag > peakBin) peakBin = mag;
        count++;
      }

      // Blend RMS and peak bin energy for punchy, musical bars
      const rms = count > 0 ? Math.sqrt(sumSq / count) : 0;
      const energy = (rms * 0.55 + peakBin * 0.45) * BAND_GAIN[band];
      if (energy > peakEnergy) peakEnergy = energy;
      if (energy > 0.0015) anySignal = true;

      const db = energy > 1e-6 ? 20 * Math.log10(energy) : -120;
      const normalized = Math.max(0, Math.min(1, (db - FLOOR_DB) / (CEIL_DB - FLOOR_DB)));
      // Slight gentle power curve for lively dynamic contrast
      const shaped = Math.pow(normalized, 1.15);
      this.frameOut[band] = Math.max(0, Math.min(255, Math.round(shaped * 255)));
    }

    // Track gentle auto-gain note without clipping silence
    if (anySignal) {
      this.lastSignalAt = Date.now();
      this.autoGainFloor = Math.max(this.autoGainFloor * 0.995, peakEnergy);
    }

    // Send 7-byte binary frame to all connected clients (after 1.2s of silence, send zeroed floor)
    if (!anySignal && Date.now() - this.lastSignalAt > 1200) {
      this.frameOut.fill(0);
    }

    for (const ws of this.clients) {
      if (ws.readyState === 1 && ws.bufferedAmount < 1024) {
        try {
          ws.send(this.frameOut, { binary: true });
        } catch {
          // Ignore send errors
        }
      }
    }
  }
}

export const spectrumAnalyzer = new SpectrumAnalyzer();
