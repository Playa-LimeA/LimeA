import { Carousel } from 'antd';
import type { CarouselRef } from 'antd/es/carousel';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import { useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { Button } from '../../components/ui/button';
import { coverSrc, fallbackCover, useCoverAlbum, type CoverEntry } from './cover-album';
import { CoverAlbumManager } from './cover-album-manager';
import './profile-cover.css';

function CoverImage({ entry }: { entry: CoverEntry }) {
  return (
    <img
      className="profile-cover-image"
      alt=""
      draggable={false}
      src={coverSrc(entry)}
      onError={(event) => {
        if (event.currentTarget.getAttribute('src') !== fallbackCover)
          event.currentTarget.src = fallbackCover;
      }}
    />
  );
}

export function ProfileCover({ placement }: { placement: 'profile' | 'moments' }) {
  const { t } = useTranslation('shell');
  const album = useCoverAlbum();
  const selected = album.status === 'loading' ? [] : album.entries.filter((entry) => entry.enabled);
  const sequence = JSON.stringify(selected.map((entry) => entry.id));
  const [slide, setSlide] = useState({ sequence, index: 0 });
  const current = selected[slide.sequence === sequence ? slide.index : 0] ?? selected[0];
  const container = useRef<HTMLDivElement>(null);
  const carousel = useRef<CarouselRef>(null);
  const [onScreen, setOnScreen] = useState(false);
  const [reducedMotion, setReducedMotion] = useState(
    () => window.matchMedia('(prefers-reduced-motion: reduce)').matches,
  );
  const [hovered, setHovered] = useState(false);
  const [focused, setFocused] = useState(false);
  const [editing, setEditing] = useState(false);

  useEffect(() => {
    const node = container.current;
    if (!node) return;
    let intersects = false;
    const updateVisibility = () => setOnScreen(intersects && !document.hidden);
    const observer = new IntersectionObserver(
      ([entry]) => {
        intersects = (entry?.intersectionRatio ?? 0) >= 0.5;
        updateVisibility();
      },
      { threshold: 0.5 },
    );
    observer.observe(node);
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotion = () => setReducedMotion(motion.matches);
    updateMotion();
    motion.addEventListener('change', updateMotion);
    document.addEventListener('visibilitychange', updateVisibility);
    return () => {
      observer.disconnect();
      motion.removeEventListener('change', updateMotion);
      document.removeEventListener('visibilitychange', updateVisibility);
    };
  }, []);

  return (
    <div
      ref={container}
      className={`cover-album ${placement === 'profile' ? 'profile-cover' : 'mom-cover'}`}
      role="group"
      aria-label={t('settings.profilePage.album.carousel')}
      data-cover-id={current?.id}
      data-cover-count={selected.length}
      onMouseEnter={() => setHovered(true)}
      onMouseLeave={() => setHovered(false)}
      onFocus={() => setFocused(true)}
      onBlur={(event) => {
        if (!event.currentTarget.contains(event.relatedTarget)) setFocused(false);
      }}
    >
      {selected.length > 1 ? (
        <>
          <Carousel
            key={sequence}
            ref={carousel}
            effect="fade"
            autoplay={
              album.status === 'ready' &&
              onScreen &&
              !reducedMotion &&
              !hovered &&
              !focused &&
              !editing
            }
            autoplaySpeed={8000}
            speed={reducedMotion ? 0 : 500}
            dots={false}
            pauseOnFocus={false}
            pauseOnHover={false}
            afterChange={(index) => setSlide({ sequence, index })}
          >
            {selected.map((entry) => (
              <div key={entry.id}>
                <CoverImage entry={entry} />
              </div>
            ))}
          </Carousel>
          <div className="cover-album-navigation">
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('settings.profilePage.album.previous')}
              onClick={() => carousel.current?.prev()}
            >
              <ChevronLeft aria-hidden="true" />
            </Button>
            <Button
              type="button"
              variant="ghost"
              size="icon-sm"
              aria-label={t('settings.profilePage.album.next')}
              onClick={() => carousel.current?.next()}
            >
              <ChevronRight aria-hidden="true" />
            </Button>
          </div>
        </>
      ) : current ? (
        <CoverImage entry={current} />
      ) : null}
      {placement === 'profile' && (
        <div className="profile-cover-actions">
          <CoverAlbumManager album={album} onOpenChange={setEditing} />
        </div>
      )}
    </div>
  );
}
