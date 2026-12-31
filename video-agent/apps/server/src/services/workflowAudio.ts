import { writeFileSync } from 'node:fs';

const SAMPLE_RATE = 44100;

export function readWavDuration(buffer: Buffer): number {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    return 0;
  }
  let offset = 12;
  let byteRate = 0;
  let dataSize = 0;
  while (offset + 8 <= buffer.length) {
    const id = buffer.toString('ascii', offset, offset + 4);
    const size = buffer.readUInt32LE(offset + 4);
    if (id === 'fmt ' && offset + 16 <= buffer.length) {
      byteRate = buffer.readUInt32LE(offset + 16);
    } else if (id === 'data') {
      dataSize = Math.min(size, buffer.length - offset - 8);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  if (!byteRate || !dataSize) {
    return 0;
  }
  return dataSize / byteRate;
}

// 百炼返回的 WAV 可能带占位长度，按真实 data 大小归一化头部
export function normalizeWav(buffer: Buffer): Buffer {
  if (buffer.length < 44 || buffer.toString('ascii', 0, 4) !== 'RIFF' || buffer.toString('ascii', 8, 12) !== 'WAVE') {
    throw new Error('TTS 返回的音频不是有效的 WAV 文件');
  }
  const out = Buffer.from(buffer);
  out.writeUInt32LE(out.length - 8, 4);
  let offset = 12;
  while (offset + 8 <= out.length) {
    const id = out.toString('ascii', offset, offset + 4);
    const size = out.readUInt32LE(offset + 4);
    if (id === 'data') {
      out.writeUInt32LE(out.length - offset - 8, offset + 4);
      break;
    }
    offset += 8 + size + (size % 2);
  }
  return out;
}

function createPcm(durationSec: number): { samples: Int16Array; write: (path: string) => void } {
  const frames = Math.max(1, Math.round(durationSec * SAMPLE_RATE));
  const channels = 2;
  const samples = new Int16Array(frames * channels);
  return {
    samples,
    write(filePath: string) {
      const dataSize = samples.length * 2;
      const buffer = Buffer.alloc(44 + dataSize);
      buffer.write('RIFF', 0, 'ascii');
      buffer.writeUInt32LE(36 + dataSize, 4);
      buffer.write('WAVE', 8, 'ascii');
      buffer.write('fmt ', 12, 'ascii');
      buffer.writeUInt32LE(16, 16);
      buffer.writeUInt16LE(1, 20);
      buffer.writeUInt16LE(channels, 22);
      buffer.writeUInt32LE(SAMPLE_RATE, 24);
      buffer.writeUInt32LE(SAMPLE_RATE * channels * 2, 28);
      buffer.writeUInt16LE(channels * 2, 32);
      buffer.writeUInt16LE(16, 34);
      buffer.write('data', 36, 'ascii');
      buffer.writeUInt32LE(dataSize, 40);
      for (let i = 0; i < samples.length; i += 1) {
        buffer.writeInt16LE(samples[i], 44 + i * 2);
      }
      writeFileSync(filePath, buffer);
    },
  };
}

function clamp16(value: number): number {
  return Math.max(-32768, Math.min(32767, Math.round(value)));
}

// 程序化生成轻量 BGM（无需 numpy），节奏与 6 beat 短视频一致
export function writeBgmWav(filePath: string, durationSec: number): void {
  const pcm = createPcm(durationSec);
  const chords = [
    [174.61, 220.0, 261.63],
    [196.0, 246.94, 293.66],
    [146.83, 174.61, 220.0],
    [164.81, 207.65, 246.94],
  ];
  const bar = 2.6;
  let seed = 42;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  const frames = pcm.samples.length / 2;
  for (let i = 0; i < frames; i += 1) {
    const t = i / SAMPLE_RATE;
    const barIndex = Math.floor(t / bar) % chords.length;
    const chord = chords[barIndex];
    const beat = t % 0.65;
    const kick = Math.exp(-beat * 26) * Math.sin(2 * Math.PI * (62 - beat * 24) * beat) * 0.55;
    let pad = 0;
    for (const freq of chord) {
      pad += Math.sin(2 * Math.PI * freq * t) * 0.08 + Math.sin(2 * Math.PI * freq * 2 * t) * 0.025;
    }
    const arpIndex = Math.floor(t / 0.325) % chord.length;
    const arpEnv = Math.exp(-((t % 0.325) * 12));
    const arp = Math.sin(2 * Math.PI * chord[arpIndex] * 2 * t) * arpEnv * 0.11;
    const hat = (rand() * 2 - 1) * Math.exp(-((t % 0.1625) * 90)) * 0.035;
    const fadeIn = Math.min(1, t / 0.8);
    const fadeOut = Math.min(1, Math.max(0, (durationSec - t) / 1.2));
    const sample = (pad + arp + kick + hat) * fadeIn * fadeOut * 0.78;
    const value = clamp16(sample * 32767);
    pcm.samples[i * 2] = value;
    pcm.samples[i * 2 + 1] = value;
  }
  pcm.write(filePath);
}

export function writeWhooshWav(filePath: string): void {
  const duration = 0.62;
  const pcm = createPcm(duration);
  let seed = 7;
  const rand = () => {
    seed = (seed * 1664525 + 1013904223) >>> 0;
    return seed / 4294967296;
  };
  let smooth = 0;
  const frames = pcm.samples.length / 2;
  for (let i = 0; i < frames; i += 1) {
    const t = i / SAMPLE_RATE;
    const progress = t / duration;
    const env = Math.pow(Math.sin(Math.PI * progress), 1.8);
    const noise = rand() * 2 - 1;
    smooth = smooth * 0.72 + noise * 0.28;
    const sweep = Math.sin(2 * Math.PI * (180 + progress * 900) * t) * 0.16;
    const sample = (smooth * 0.75 + sweep) * env * 0.55;
    const value = clamp16(sample * 32767);
    pcm.samples[i * 2] = value;
    pcm.samples[i * 2 + 1] = value;
  }
  pcm.write(filePath);
}

export function writePopWav(filePath: string): void {
  const duration = 0.13;
  const pcm = createPcm(duration);
  const frames = pcm.samples.length / 2;
  for (let i = 0; i < frames; i += 1) {
    const t = i / SAMPLE_RATE;
    const env = Math.exp(-t * 42);
    const sample = Math.sin(2 * Math.PI * (760 + t * 480) * t) * env * 0.5;
    const value = clamp16(sample * 32767);
    pcm.samples[i * 2] = value;
    pcm.samples[i * 2 + 1] = value;
  }
  pcm.write(filePath);
}
