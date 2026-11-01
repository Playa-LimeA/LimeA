import { useEffect, useState } from 'react';
import { BookOpen } from 'lucide-react';
import type { CharacterLibraryApi } from '../../../shared/contracts/character-library';

export function CharacterWorkIcon({
  services,
  workId,
  revision,
}: {
  services: Pick<CharacterLibraryApi, 'getCharacterWorkIcon'>;
  workId?: string | undefined;
  revision?: string | undefined;
}) {
  const [preview, setPreview] = useState<{ key: string; src: string | null }>();
  const key = `${workId ?? ''}:${revision ?? ''}`;
  useEffect(() => {
    let active = true;
    if (workId)
      void services
        .getCharacterWorkIcon({ workId })
        .then((src) => {
          if (active) setPreview({ key, src });
        })
        .catch(() => {});
    return () => {
      active = false;
    };
  }, [services, workId, key]);
  const src = preview?.key === key ? preview.src : null;
  return src ? (
    <img src={src} alt="" loading="lazy" onError={() => setPreview({ key, src: null })} />
  ) : (
    <BookOpen aria-hidden="true" />
  );
}
