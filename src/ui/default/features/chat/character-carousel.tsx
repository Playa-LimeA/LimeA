import { useCallback, useEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import useEmblaCarousel from 'embla-carousel-react';
import { ChevronLeft, ChevronRight } from 'lucide-react';
import type { CharacterSummary } from '../../../../shared/contracts/character-library';
import { Button } from '../../components/ui/button';
import { CharacterTile } from '../settings/character-library-page';
import './character-carousel.css';

type CarouselApi = NonNullable<ReturnType<typeof useEmblaCarousel>[1]>;

export function CharacterCarousel({
  id,
  characters,
  selectedId,
  disabled,
  onSelect,
}: {
  id: string;
  characters: CharacterSummary[];
  selectedId: string;
  disabled: boolean;
  onSelect: (id: string) => void;
}) {
  const { t } = useTranslation();
  const startIndex = Math.max(
    0,
    characters.findIndex((c) => c.characterId === selectedId),
  );
  const [index, setIndex] = useState(startIndex);
  const [navigation, setNavigation] = useState({ previous: false, next: false });
  const pointerDown = useRef(false);
  const [viewportRef, api] = useEmblaCarousel({
    align: 'center',
    containScroll: false,
    loop: false,
    startIndex,
    dragThreshold: 10,
    watchDrag: !disabled && characters.length > 1,
    watchFocus: false,
    duration: 25,
    breakpoints: { '(prefers-reduced-motion: reduce)': { duration: 0 } },
  });

  const updateCards = useCallback((carousel: CarouselApi) => {
    const snaps = carousel.scrollSnapList();
    const step = snaps.length > 1 ? snaps[1]! - snaps[0]! : 1;
    const progress = carousel.scrollProgress();
    if (!Number.isFinite(progress) || step <= 0) return;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    carousel.slideNodes().forEach((slide, slideIndex) => {
      const card = slide.firstElementChild as HTMLElement | null;
      if (!card) return;
      const distance = Math.abs((snaps[slideIndex]! - progress) / step);
      // Embla owns track motion; only the inner card scales, preserving snap measurements.
      card.style.setProperty(
        '--character-scale',
        String(reducedMotion ? 1 : Math.max(0.72, 1 - distance * 0.14)),
      );
      card.style.opacity = String(Math.max(0.28, 1 - distance * 0.24));
      card.style.visibility = distance > 2.5 ? 'hidden' : 'visible';
    });
  }, []);

  useEffect(() => {
    if (!api) return;
    const sync = (carousel: CarouselApi) => {
      setIndex(carousel.selectedScrollSnap());
      setNavigation({ previous: carousel.canScrollPrev(), next: carousel.canScrollNext() });
      updateCards(carousel);
    };
    const motion = window.matchMedia('(prefers-reduced-motion: reduce)');
    const updateMotion = () => updateCards(api);
    sync(api);
    api.on('select', sync).on('reInit', sync).on('scroll', updateCards);
    motion.addEventListener('change', updateMotion);
    return () => {
      api.off('select', sync).off('reInit', sync).off('scroll', updateCards);
      motion.removeEventListener('change', updateMotion);
    };
  }, [api, updateCards]);

  const selectCentered = useCallback(
    (carousel: CarouselApi) => {
      if (disabled || pointerDown.current) return;
      const target = carousel.selectedScrollSnap();
      const character = characters[target];
      if (!character || character.characterId === selectedId) return;
      const snaps = carousel.scrollSnapList();
      const snap = snaps[target];
      const step = snaps.length > 1 ? Math.abs(snaps[1]! - snaps[0]!) : 1;
      const progress = carousel.scrollProgress();
      if (snap === undefined || !Number.isFinite(progress) || step <= 0) return;
      // A selected snap can change before motion ends. Commit only within 1% of a card's center.
      if (Math.abs(progress - snap) > step * 0.01) return;
      onSelect(character.characterId);
    },
    [characters, disabled, onSelect, selectedId],
  );

  useEffect(() => {
    if (!api) return;
    const startDrag = () => {
      pointerDown.current = true;
    };
    const endDrag = (carousel: CarouselApi) => {
      pointerDown.current = false;
      selectCentered(carousel);
    };
    // Reinitialization cancels the old drag and can complete an interrupted snap without settle.
    const reinitialize = (carousel: CarouselApi) => {
      pointerDown.current = false;
      selectCentered(carousel);
    };
    api
      .on('pointerDown', startDrag)
      .on('pointerUp', endDrag)
      .on('settle', selectCentered)
      .on('reInit', reinitialize);
    return () => {
      api
        .off('pointerDown', startDrag)
        .off('pointerUp', endDrag)
        .off('settle', selectCentered)
        .off('reInit', reinitialize);
    };
  }, [api, selectCentered]);

  const moveTo = (nextIndex: number, focus = false) => {
    if (!api || disabled) return;
    const target = Math.max(0, Math.min(characters.length - 1, nextIndex));
    api.scrollTo(target, focus && Math.abs(target - api.selectedScrollSnap()) > 2);
    // Jumping and reduced-motion scrolling may settle before Embla updates its selected index.
    selectCentered(api);
    if (focus) {
      api.slideNodes()[target]?.querySelector('button')?.focus({ preventScroll: true });
    }
  };

  const onKeyDown = (event: KeyboardEvent<HTMLElement>) => {
    if (event.altKey || event.ctrlKey || event.metaKey || disabled) return;
    const current = api?.selectedScrollSnap() ?? index;
    const target = {
      ArrowLeft: current - 1,
      ArrowRight: current + 1,
      Home: 0,
      End: characters.length - 1,
    }[event.key];
    if (target === undefined) return;
    event.preventDefault();
    event.stopPropagation();
    moveTo(target, true);
  };

  const focused = characters[index] ?? characters[startIndex];
  return (
    <section
      id={id}
      className="character-carousel"
      aria-label={t('character.choose')}
      aria-roledescription={t('character.carousel')}
      onKeyDown={onKeyDown}
    >
      <div className="character-carousel-details">
        <span className="character-carousel-name" aria-live="polite" aria-atomic="true">
          {focused?.name}
        </span>
      </div>
      <div className="character-carousel-viewport" ref={viewportRef}>
        <div className="character-carousel-track">
          {characters.map((character, slideIndex) => (
            <div className="character-carousel-slide" key={character.characterId}>
              <CharacterTile
                character={character}
                variant="carousel"
                selected={selectedId === character.characterId}
                disabled={disabled}
                tabIndex={slideIndex === index ? 0 : -1}
                aria-label={t('character.selectNamed', { name: character.name })}
                onClick={() => moveTo(slideIndex)}
              />
            </div>
          ))}
        </div>
      </div>
      <div className="character-carousel-navigation">
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('character.previousCard')}
          disabled={disabled || !navigation.previous}
          onClick={() => moveTo((api?.selectedScrollSnap() ?? index) - 1)}
        >
          <ChevronLeft />
        </Button>
        <span>{t('character.cardPosition', { current: index + 1, total: characters.length })}</span>
        <Button
          variant="ghost"
          size="icon-sm"
          aria-label={t('character.nextCard')}
          disabled={disabled || !navigation.next}
          onClick={() => moveTo((api?.selectedScrollSnap() ?? index) + 1)}
        >
          <ChevronRight />
        </Button>
      </div>
    </section>
  );
}
