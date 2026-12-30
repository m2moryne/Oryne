import { useState } from 'react'
import { cn } from '../lib/cn'

export type Shot = { id: string; label: string; src: string; width: number; height: number; alt: string; caption: string }

/**
 * Screenshots of the dashboard behind tabs, in a plain frame. Only the page content is shown, so the images
 * stay readable at any width.
 */
export function ShotTabs({ shots, note }: { shots: Shot[]; note?: string }) {
  const [active, setActive] = useState(shots[0].id)
  const shot = shots.find((entry) => entry.id === active) ?? shots[0]

  return (
    <div>
      <div role="tablist" aria-label="Dashboard screens" className="flex flex-wrap gap-x-6 gap-y-2 border-b border-line">
        {shots.map((entry) => (
          <button
            key={entry.id}
            type="button"
            role="tab"
            id={`shot-tab-${entry.id}`}
            aria-selected={entry.id === shot.id}
            aria-controls="shot-panel"
            onClick={() => setActive(entry.id)}
            className={cn(
              'border-b-2 px-1 pb-3 pt-1 text-[0.9375rem] transition-colors',
              entry.id === shot.id ? 'border-orange font-medium' : 'border-transparent text-muted hover:text-charcoal',
            )}
          >
            {entry.label}
          </button>
        ))}
      </div>

      <figure id="shot-panel" role="tabpanel" aria-labelledby={`shot-tab-${shot.id}`} className="mt-8">
        <div className="border border-line bg-white shadow-[0_24px_60px_-30px_rgba(32,32,32,0.35)]">
          <img src={shot.src} alt={shot.alt} width={shot.width} height={shot.height} loading="lazy" className="block h-auto w-full" />
        </div>
        <figcaption className="mt-5 flex flex-wrap items-baseline justify-between gap-x-8 gap-y-2 text-sm">
          <span className="max-w-xl leading-relaxed">{shot.caption}</span>
          {note && <span className="text-muted">{note}</span>}
        </figcaption>
      </figure>
    </div>
  )
}
