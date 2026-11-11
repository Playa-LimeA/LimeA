import { ChevronDown } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { Button } from './ui/button';
import { Popover, PopoverContent, PopoverTrigger } from './ui/popover';
import { Slider } from './ui/slider';
import { IMAGE_ZOOM_STOPS, nearestZoomStop, stepImageZoom } from './image-viewport';

export function ImageZoomControl({
  scale,
  isFit,
  onChange,
}: {
  scale: number;
  isFit: boolean;
  onChange: (value: number | null) => void;
}) {
  const { t } = useTranslation('shell');
  const percent = `${Math.round(scale * 100)}%`;
  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          variant="ghost"
          size="sm"
          className="image-zoom-trigger"
          aria-label={t('files.image.zoom', { percent })}
        >
          {percent}
          <ChevronDown size={13} aria-hidden="true" />
        </Button>
      </PopoverTrigger>
      <PopoverContent align="end" className="image-zoom-popover">
        <div className="image-zoom-heading">
          <span>{t('files.image.zoomLevel')}</span>
          <span>{isFit ? t('files.image.fitValue', { percent }) : percent}</span>
        </div>
        <Slider
          min={0}
          max={IMAGE_ZOOM_STOPS.length - 1}
          step={1}
          value={[nearestZoomStop(scale)]}
          aria-label={t('files.image.zoomLevel')}
          aria-valuetext={isFit ? t('files.image.fitValue', { percent }) : percent}
          onPointerDown={() => onChange(IMAGE_ZOOM_STOPS[nearestZoomStop(scale)]!)}
          onKeyDown={(event) => {
            let next: number;
            switch (event.key) {
              case 'ArrowLeft':
              case 'ArrowDown':
                next = stepImageZoom(scale, -1);
                break;
              case 'ArrowRight':
              case 'ArrowUp':
                next = stepImageZoom(scale, 1);
                break;
              case 'Home':
                next = IMAGE_ZOOM_STOPS[0];
                break;
              case 'End':
                next = IMAGE_ZOOM_STOPS.at(-1)!;
                break;
              default:
                return;
            }
            event.preventDefault();
            onChange(next);
          }}
          onValueChange={([index]) => {
            if (index !== undefined) onChange(IMAGE_ZOOM_STOPS[index]!);
          }}
        />
        <div className="image-zoom-stops" aria-hidden="true">
          {IMAGE_ZOOM_STOPS.map((stop) => (
            <span key={stop}>{stop * 100}</span>
          ))}
        </div>
        <div className="image-zoom-actions">
          <Button variant="ghost" size="sm" aria-pressed={isFit} onClick={() => onChange(null)}>
            {t('files.image.fit')}
          </Button>
          <Button
            variant="ghost"
            size="sm"
            aria-pressed={!isFit && scale === 1}
            onClick={() => onChange(1)}
          >
            {t('files.image.actualSize')}
          </Button>
        </div>
      </PopoverContent>
    </Popover>
  );
}
