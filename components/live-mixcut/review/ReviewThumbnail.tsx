'use client';

import { useEffect, useRef, type ComponentPropsWithoutRef } from 'react';

let observer: IntersectionObserver | null = null;

/** Native image preloading can queue several screens of FFmpeg thumbnails ahead
 * of the player's media requests. Fetch only cards visible in their scroll pane. */
export default function ReviewThumbnail({ src, alt, ...props }: ComponentPropsWithoutRef<'img'> & { src: string }) {
  const ref = useRef<HTMLImageElement>(null);
  useEffect(() => {
    const image = ref.current;
    if (!image) return;
    observer ??= new IntersectionObserver(entries => {
      for (const entry of entries) {
        if (!entry.isIntersecting) continue;
        const target = entry.target as HTMLImageElement;
        if (target.dataset.thumbnail) target.src = target.dataset.thumbnail;
        observer?.unobserve(target);
      }
    });
    observer.observe(image);
    return () => observer?.unobserve(image);
  }, [src]);
  // eslint-disable-next-line @next/next/no-img-element
  return <img key={src} {...props} ref={ref} data-thumbnail={src} alt={alt} decoding="async" fetchPriority="low" />;
}
