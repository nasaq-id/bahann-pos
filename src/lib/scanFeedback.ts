'use client'

/**
 * What a scan sounds like at the counter, as on a supermarket till: one short high beep when the code names an
 * item, two low ones when it does not, so the cashier knows without looking at the screen. Phones also vibrate.
 * Made with the Web Audio API (no sound file to load, works offline). A scanner's keystrokes count as the user
 * acting on the page, so the browser lets it play; if it cannot, the scan simply stays silent.
 */
let audio: AudioContext | null = null

function context(): AudioContext | null {
  if (typeof window === 'undefined') return null
  const Ctor =
    window.AudioContext ?? (window as unknown as { webkitAudioContext?: typeof AudioContext }).webkitAudioContext
  if (!Ctor) return null
  audio ??= new Ctor()
  if (audio.state === 'suspended') void audio.resume()
  return audio
}

function tone(ctx: AudioContext, frequency: number, startsIn: number, seconds: number) {
  const osc = ctx.createOscillator()
  const gain = ctx.createGain()
  osc.type = 'square'
  osc.frequency.value = frequency
  const at = ctx.currentTime + startsIn
  gain.gain.setValueAtTime(0.0001, at)
  gain.gain.exponentialRampToValueAtTime(0.08, at + 0.01)
  gain.gain.exponentialRampToValueAtTime(0.0001, at + seconds)
  osc.connect(gain).connect(ctx.destination)
  osc.start(at)
  osc.stop(at + seconds + 0.02)
}

export function scanFeedback(result: 'found' | 'unknown') {
  try {
    const ctx = context()
    if (ctx) {
      if (result === 'found') tone(ctx, 1800, 0, 0.08)
      else {
        tone(ctx, 420, 0, 0.12)
        tone(ctx, 420, 0.18, 0.12)
      }
    }
    navigator.vibrate?.(result === 'found' ? 40 : [80, 60, 80])
  } catch {
    /* no sound on this device */
  }
}
