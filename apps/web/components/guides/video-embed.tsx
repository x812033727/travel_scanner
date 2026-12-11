"use client";

import { useState } from "react";

/**
 * A YouTube video in an article. Until the reader presses play the page holds only a poster
 * image and a button: no player script, no third-party cookie, no layout cost. The player
 * then loads from the no-cookie host the site's frame policy already allows.
 */
export function VideoEmbed({ videoId, title, caption, playLabel }: {
  videoId: string; title: string; caption?: string; playLabel?: string;
}) {
  const [playing, setPlaying] = useState(false);
  return (
    <figure className="grid gap-2">
      <div className="relative aspect-video overflow-hidden rounded-2xl border border-[var(--line)] bg-black shadow-[var(--shadow-sm)]">
        {playing ? (
          <iframe
            src={`https://www.youtube-nocookie.com/embed/${videoId}?autoplay=1&rel=0`}
            title={title}
            allow="accelerometer; autoplay; clipboard-write; encrypted-media; gyroscope; picture-in-picture; web-share"
            allowFullScreen
            referrerPolicy="strict-origin-when-cross-origin"
            className="absolute inset-0 size-full border-0"
          />
        ) : (
          <button
            type="button"
            onClick={() => setPlaying(true)}
            aria-label={playLabel ? `${playLabel}: ${title}` : title}
            className="group absolute inset-0 grid size-full place-items-center"
          >
            {/* eslint-disable-next-line @next/next/no-img-element -- a third-party poster, not ours to optimise */}
            <img
              src={`https://i.ytimg.com/vi/${videoId}/hqdefault.jpg`}
              alt=""
              loading="lazy"
              decoding="async"
              className="absolute inset-0 size-full object-cover opacity-90 transition-opacity group-hover:opacity-100"
            />
            <span aria-hidden="true" className="relative grid size-16 place-items-center rounded-full bg-black/70 text-2xl text-white transition-transform group-hover:scale-105">▶</span>
          </button>
        )}
      </div>
      <figcaption className="text-sm leading-6 text-[var(--muted)]">{caption?.trim() || title}</figcaption>
    </figure>
  );
}
