import { useEffect, useRef, useState } from 'react'
import { Reveal } from '../../components/Reveal'
import { Section } from '../../components/Section'
import { cn } from '../../lib/cn'

/** The beats of the film, in seconds from its start (16 s loop). */
const beats = [
  { at: 0, title: 'Set the mandate', text: 'The owner gives the agent a budget, a cap per payment and a list of services it may pay.' },
  { at: 3.5, title: 'The agent pays as it works', text: 'It signs a USDC transfer for a service. The wallet contract checks it against the mandate.' },
  { at: 7.5, title: 'Inside the limits, it settles', text: 'The payment passes the gate and lands in the wallet of the service in seconds.' },
  { at: 9.8, title: 'Outside them, nothing moves', text: 'A payment over the limit meets a closed gate. The agent can ask its owner instead.' },
]

/**
 * A 16-second loop, made in Blender, of one payment: allowed through the limit
 * gate, and a bigger one refused. Plays muted when on screen; with reduced
 * motion it stays on its first frame and the steps are clickable.
 */
export function Film() {
  const video = useRef<HTMLVideoElement>(null)
  const [time, setTime] = useState(0)
  const [reduced, setReduced] = useState(false)

  useEffect(() => {
    const query = window.matchMedia('(prefers-reduced-motion: reduce)')
    setReduced(query.matches)
    const element = video.current
    if (!element || query.matches) return
    // Play only while it is on screen.
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (entry.isIntersecting) void element.play().catch(() => undefined)
        else element.pause()
      },
      { threshold: 0.35 },
    )
    observer.observe(element)
    return () => observer.disconnect()
  }, [])

  useEffect(() => {
    const element = video.current
    if (!element) return
    let frame = 0
    const tick = () => {
      setTime(element.currentTime)
      frame = requestAnimationFrame(tick)
    }
    const start = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(tick)
    }
    const stop = () => cancelAnimationFrame(frame)
    element.addEventListener('play', start)
    element.addEventListener('pause', stop)
    element.addEventListener('seeked', () => setTime(element.currentTime))
    return () => {
      stop()
      element.removeEventListener('play', start)
      element.removeEventListener('pause', stop)
    }
  }, [])

  const active = beats.reduce((current, beat, index) => (time >= beat.at ? index : current), 0)

  const jump = (at: number) => {
    const element = video.current
    if (!element) return
    element.currentTime = at + 0.05
    if (!reduced) void element.play().catch(() => undefined)
    setTime(at)
  }

  return (
    <Section id="film" labelledBy="film-title" tone="white">
      <Reveal>
        <h2 id="film-title" className="type-statement max-w-[16ch]">
          One payment, start to finish.
        </h2>
      </Reveal>

      <Reveal delay={120} className="mt-12 grid items-center gap-x-10 gap-y-8 lg:grid-cols-12">
        <div className="overflow-hidden bg-[#0b0613] lg:col-span-7">
          <video
            ref={video}
            muted
            loop={!reduced}
            playsInline
            preload="metadata"
            poster="/film/poster.webp"
            aria-label="An animation of one payment: an agent pays a service through a limit gate into a wallet, and a payment over the limit is refused."
            className="aspect-video w-full"
          >
            <source src="/film/oryne-payment.webm" type="video/webm" />
            <source src="/film/oryne-payment.mp4" type="video/mp4" />
          </video>
        </div>

        <ol className="grid gap-x-6 gap-y-4 sm:grid-cols-2 lg:col-span-5 lg:grid-cols-1">
          {beats.map((beat, index) => (
            <li key={beat.title}>
              <button
                type="button"
                onClick={() => jump(beat.at)}
                aria-current={index === active}
                className={cn(
                  'block w-full border-t-2 pt-3 text-left transition-colors duration-300',
                  index === active ? 'border-charcoal' : 'border-line text-muted hover:border-charcoal/50',
                )}
              >
                <span className="type-label tabular-nums">{String(index + 1).padStart(2, '0')}</span>
                <span className="mt-2 block text-base font-medium tracking-[-0.01em]">{beat.title}</span>
                <span className="mt-1.5 block text-sm leading-relaxed text-muted">{beat.text}</span>
              </button>
            </li>
          ))}
        </ol>
      </Reveal>
    </Section>
  )
}
