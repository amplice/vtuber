// Audio playback — plays PCM audio chunks from the server and provides amplitude for lip sync.

let audioContext: AudioContext | null = null;
let analyser: AnalyserNode | null = null;
let nextPlayTime = 0;
const frequencyData = new Uint8Array(256);

function getContext(): AudioContext {
  if (!audioContext) {
    audioContext = new AudioContext({ sampleRate: 24000 });
    analyser = audioContext.createAnalyser();
    analyser.fftSize = 512;
    analyser.smoothingTimeConstant = 0.3;
    analyser.connect(audioContext.destination);
  }
  return audioContext;
}

// Decode base64 Int16 PCM to Float32Array
function decodeBase64PCM(base64: string): Float32Array {
  const binaryStr = atob(base64);
  const bytes = new Uint8Array(binaryStr.length);
  for (let i = 0; i < binaryStr.length; i++) {
    bytes[i] = binaryStr.charCodeAt(i);
  }
  const int16 = new Int16Array(bytes.buffer);
  const float32 = new Float32Array(int16.length);
  for (let i = 0; i < int16.length; i++) {
    float32[i] = int16[i] / (int16[i] < 0 ? 0x8000 : 0x7fff);
  }
  return float32;
}

// Speech speed multiplier (1.0 = normal, 1.2 = 20% faster, etc.)
const SPEECH_SPEED = 1.07;

// Queue an audio chunk for gapless playback
export function playAudioChunk(base64Samples: string, sampleRate: number): void {
  const ctx = getContext();

  // Resume context if suspended (browser autoplay policy)
  if (ctx.state === "suspended") {
    ctx.resume();
  }

  const pcm = decodeBase64PCM(base64Samples);
  const buffer = ctx.createBuffer(1, pcm.length, sampleRate);
  buffer.getChannelData(0).set(pcm);

  const source = ctx.createBufferSource();
  source.buffer = buffer;
  source.playbackRate.value = SPEECH_SPEED;
  source.connect(analyser!);

  // Schedule for gapless playback (account for speed)
  const now = ctx.currentTime;
  if (nextPlayTime < now) {
    nextPlayTime = now;
  }
  source.start(nextPlayTime);
  nextPlayTime += buffer.duration / SPEECH_SPEED;
}

// Get current audio amplitude (0-1) for lip sync
export function getAmplitude(): number {
  if (!analyser) return 0;
  analyser.getByteFrequencyData(frequencyData);

  // Focus on voice frequency range (~300-3000 Hz)
  // With 512 FFT at 24kHz, each bin is ~46.9 Hz
  // Bins 6-64 cover roughly 280-3000 Hz
  let sum = 0;
  const start = 6;
  const end = 64;
  for (let i = start; i < end; i++) {
    sum += frequencyData[i];
  }
  const avg = sum / (end - start) / 255;
  return Math.min(1, avg * 2.5); // boost and clamp
}

// Check if audio is currently playing
export function isPlaying(): boolean {
  if (!audioContext) return false;
  return audioContext.currentTime < nextPlayTime;
}
