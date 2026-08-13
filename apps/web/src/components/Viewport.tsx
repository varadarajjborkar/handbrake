'use client';

import type { BoundingBox } from '@handbrake/core/contract';
import { cn } from '@handbrake/ui';
import { useState } from 'react';
import { screenshotUrl } from '@/lib/api';

/**
 * The screenshot, with the acted-on element outlined.
 *
 * The box arrives in viewport coordinates from the observer, and the image is
 * that same viewport, so the outline is placed as a percentage of the image's
 * natural size. That keeps it correct at any rendered width without the API
 * having to know how wide the browser window is.
 */
export function Viewport({
  screenshotKey,
  targetBox,
  className,
  fadeKey,
}: {
  screenshotKey: string | null;
  targetBox: BoundingBox | null;
  className?: string;
  /** Changing this crossfades the image -- used by replay. */
  fadeKey?: string | number;
}) {
  const [size, setSize] = useState<{ width: number; height: number } | null>(null);

  /*
   * Measured from a ref as well as from `onLoad`: a cached screenshot can
   * finish loading before React attaches its handler, and the outline silently
   * never appearing is precisely the failure this component must not have.
   */
  const measure = (image: HTMLImageElement | null): void => {
    if (!image?.complete || image.naturalWidth === 0) return;
    setSize((current) =>
      current?.width === image.naturalWidth && current.height === image.naturalHeight
        ? current
        : { width: image.naturalWidth, height: image.naturalHeight },
    );
  };

  if (!screenshotKey) {
    return (
      <div
        className={cn(
          'border-line bg-surface flex aspect-square w-full items-center justify-center rounded-[var(--radius-card)] border border-dashed',
          className,
        )}
      >
        <p className="text-fg-faint max-w-[22ch] text-center text-xs leading-relaxed">
          No screenshot for this step. Evidence is captured after the action settles.
        </p>
      </div>
    );
  }

  const percent =
    targetBox && size
      ? {
          left: `${(targetBox.x / size.width) * 100}%`,
          top: `${(targetBox.y / size.height) * 100}%`,
          width: `${(targetBox.width / size.width) * 100}%`,
          height: `${(targetBox.height / size.height) * 100}%`,
        }
      : null;

  return (
    <div
      className={cn(
        'border-line bg-surface relative overflow-hidden rounded-[var(--radius-card)] border',
        className,
      )}
    >
      <img
        key={fadeKey ?? screenshotKey}
        src={screenshotUrl(screenshotKey)}
        alt="Screenshot of the target page at this step"
        className="hb-enter block w-full"
        ref={measure}
        onLoad={(event) => measure(event.currentTarget)}
      />
      {percent ? (
        <span
          aria-hidden="true"
          className="outline-accent pointer-events-none absolute rounded-[2px] outline outline-1"
          style={{
            ...percent,
            // A soft halo so a 1px outline stays findable on a busy page
            // without drawing a box that competes with the page itself.
            boxShadow: '0 0 0 9999px color-mix(in srgb, #0A0A0B 55%, transparent)',
          }}
        />
      ) : null}
    </div>
  );
}
