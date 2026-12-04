// Small browser helpers: downloads, clipboard, reduced motion, patch-click audio.
import { useEffect, useState } from 'react';

export function downloadBlob(fileName: string, data: BlobPart, type: string): void {
  const url = URL.createObjectURL(new Blob([data], { type }));
  const anchor = document.createElement('a');
  anchor.href = url;
  anchor.download = fileName;
  anchor.rel = 'noopener';
  document.body.appendChild(anchor);
  anchor.click();
  anchor.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

export async function copyText(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

const REDUCED_MOTION = '(prefers-reduced-motion: reduce)';

/** Tracks the OS `prefers-reduced-motion: reduce` setting. */
export function usePrefersReducedMotion(): boolean {
  const query = () => typeof window !== 'undefined' && typeof window.matchMedia === 'function' ? window.matchMedia(REDUCED_MOTION) : null;
  const [reduced, setReduced] = useState(() => query()?.matches ?? false);
  useEffect(() => {
    const mq = query();
    if (!mq) return;
    const onChange = () => setReduced(mq.matches);
    onChange();
    mq.addEventListener('change', onChange);
    return () => mq.removeEventListener('change', onChange);
  }, []);
  return reduced;
}

let audioContext: AudioContext | null = null;

/**
 * A short, quiet brass "patch" click: a filtered noise transient plus a low
 * body tone. Only called when the user has switched sound on.
 */
export function playPatchClick(variant: 'connect' | 'reject' | 'tap' = 'connect'): void {
  const Ctor = typeof window !== 'undefined' ? window.AudioContext : undefined;
  if (!Ctor) return;
  audioContext ??= new Ctor();
  const ctx = audioContext;
  if (ctx.state === 'suspended') void ctx.resume();
  const t = ctx.currentTime;

  const length = Math.floor(ctx.sampleRate * 0.03);
  const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
  const data = buffer.getChannelData(0);
  for (let i = 0; i < length; i++) data[i] = (Math.random() * 2 - 1) * (1 - i / length) ** 3;
  const noise = ctx.createBufferSource();
  noise.buffer = buffer;
  const band = ctx.createBiquadFilter();
  band.type = 'bandpass';
  band.frequency.value = variant === 'reject' ? 900 : 2400;
  band.Q.value = 3;
  const noiseGain = ctx.createGain();
  noiseGain.gain.value = 0.18;
  noise.connect(band).connect(noiseGain).connect(ctx.destination);
  noise.start(t);

  const body = ctx.createOscillator();
  body.type = variant === 'reject' ? 'sawtooth' : 'triangle';
  body.frequency.setValueAtTime(variant === 'reject' ? 140 : variant === 'tap' ? 520 : 330, t);
  body.frequency.exponentialRampToValueAtTime(variant === 'reject' ? 90 : 180, t + 0.08);
  const bodyGain = ctx.createGain();
  bodyGain.gain.setValueAtTime(0.0001, t);
  bodyGain.gain.exponentialRampToValueAtTime(variant === 'reject' ? 0.05 : 0.07, t + 0.004);
  bodyGain.gain.exponentialRampToValueAtTime(0.0001, t + 0.12);
  body.connect(bodyGain).connect(ctx.destination);
  body.start(t);
  body.stop(t + 0.14);
}

export function isEditableTarget(target: EventTarget | null): boolean {
  if (!(target instanceof HTMLElement)) return false;
  const tag = target.tagName;
  return tag === 'INPUT' || tag === 'TEXTAREA' || tag === 'SELECT' || target.isContentEditable;
}

/** Reads a user-picked file as text. */
export function readFileText(file: File): Promise<string> {
  if (typeof file.text === 'function') return file.text();
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error ?? new Error('Could not read ' + file.name));
    reader.readAsText(file);
  });
}
