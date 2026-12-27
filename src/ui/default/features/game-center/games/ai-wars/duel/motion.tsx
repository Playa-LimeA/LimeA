import { useEffect, useRef, useState } from 'react';
import type { Duelist } from '@/shared/games/ai-wars/match';
import type { Seat } from '@/shared/games/ai-wars/engine';
import { rangesFor, type Motion, type Release } from '@/shared/games/ai-wars/motion';
import type { GamePageProps } from '../../../game-registry';
import { openPackRange } from '../../../pack-library';

export type Services = GamePageProps['services'];
export type { Motion };
export { rangesFor };

function useMedia(
  services: Services,
  hero: Duelist,
  seat: Seat,
  kind: 'idle' | 'skill',
  pack: Motion,
) {
  const [url, setUrl] = useState<string>();
  useEffect(() => {
    const ranges = rangesFor(pack, hero, seat);
    if (!pack || !ranges) return;
    const controller = new AbortController();
    let current: string | undefined;
    let image: FileReader | undefined;
    const { offset, length } = ranges[kind];
    const data = openPackRange(services, 'ai-wars', pack, offset, length, controller.signal);
    async function readAsset() {
      const reader = data.getReader();
      const parts: BlobPart[] = [];
      try {
        while (true) {
          const chunk = await reader.read();
          if (chunk.done) break;
          parts.push(chunk.value);
        }
        return new Blob(parts, { type: kind === 'skill' ? 'video/mp4' : 'image/webp' });
      } finally {
        reader.releaseLock();
      }
    }
    void readAsset()
      .then((blob) => {
        if (controller.signal.aborted) return;
        // The host allows data: images but reserves blob: URLs for media.
        if (kind === 'idle') {
          image = new FileReader();
          image.onload = () => {
            if (!controller.signal.aborted && typeof image?.result === 'string')
              setUrl(image.result);
          };
          image.readAsDataURL(blob);
          return;
        }
        current = URL.createObjectURL(blob);
        setUrl(current);
      })
      .catch((error) => {
        if (!controller.signal.aborted) {
          console.warn('AI Wars: unavailable motion asset', hero, kind, error);
          setUrl('');
        }
      });
    return () => {
      controller.abort();
      image?.abort();
      if (current) URL.revokeObjectURL(current);
    };
  }, [pack, hero, seat, services, kind]);
  return pack ? url : undefined;
}

export function Idle({
  services,
  hero,
  seat,
  enabled,
  fallback,
  className,
  alt = hero,
}: {
  services: Services;
  hero: Duelist;
  seat: Seat;
  enabled: Motion;
  fallback: string | undefined;
  className?: string;
  alt?: string;
}) {
  const url = useMedia(services, hero, seat, 'idle', enabled);
  const [failed, setFailed] = useState(false);
  const animated = !!url && !failed;
  return (
    <img
      className={className}
      data-animated={animated}
      src={animated ? url : fallback}
      alt={alt}
      onError={animated ? () => setFailed(true) : undefined}
    />
  );
}

// The registered clips store premultiplied colour and its matte side by side.
// Decode just the displayed pixels, keeping the original pose anchor for both seats.
export function SkillClip({
  services,
  hero,
  seat,
  pack,
  finish,
  paused,
}: {
  services: Services;
  hero: Duelist;
  seat: Seat;
  pack: Release;
  finish: () => void;
  paused: boolean;
}) {
  const url = useMedia(services, hero, seat, 'skill', pack);
  const canvas = useRef<HTMLCanvasElement>(null);
  const movie = useRef<HTMLVideoElement>(null);
  useEffect(() => {
    if (url === '') {
      finish();
      return;
    }
    if (!url || !canvas.current) return;
    const ctx = canvas.current.getContext('2d');
    if (!ctx) {
      finish();
      return;
    }
    const video = document.createElement('video');
    movie.current = video;
    video.muted = true;
    video.playsInline = true;
    const w = canvas.current.width;
    const scratch = document.createElement('canvas');
    scratch.width = w * 2;
    scratch.height = w;
    const packed = scratch.getContext('2d', { willReadFrequently: true })!;
    const out = ctx.createImageData(w, w);
    let id = 0;
    function paint() {
      if (!ctx || movie.current !== video) return;
      try {
        packed.drawImage(video, 0, 0, 2 * w, w);
        const pixels = packed.getImageData(0, 0, 2 * w, w).data;
        for (let row = 0, k = 0; row < w; row++) {
          for (let j = row * w * 8, end = j + w * 4; j < end; j += 4, k += 4) {
            const a = pixels[j + 4 * w]!;
            out.data[k + 3] = a < 5 ? 0 : a > 250 ? 255 : a;
            if (a < 5) continue;
            const scale = a > 250 ? 1 : 255 / a;
            out.data[k] = pixels[j]! * scale;
            out.data[k + 1] = pixels[j + 1]! * scale;
            out.data[k + 2] = pixels[j + 2]! * scale;
          }
        }
        ctx.putImageData(out, 0, 0);
        canvas.current?.classList.add('ready');
        id = video.requestVideoFrameCallback(paint);
      } catch {
        finish();
      }
    }
    video.onended = video.onerror = finish;
    video.src = url;
    id = video.requestVideoFrameCallback(paint);
    return () => {
      movie.current = null;
      video.cancelVideoFrameCallback(id);
      video.onended = video.onerror = null;
      video.pause();
      video.removeAttribute('src');
      video.load();
    };
  }, [finish, url]);
  useEffect(() => {
    const video = movie.current;
    if (!video) return;
    let live = true;
    if (paused) video.pause();
    else
      void video.play().catch(() => {
        if (live && movie.current === video) finish();
      });
    return () => {
      live = false;
    };
  }, [paused, url, finish]);
  return <canvas className="aw-clip-player" width={640} height={640} ref={canvas} />;
}
