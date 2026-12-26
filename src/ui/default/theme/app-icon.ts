import original from '../../../../resources/icon.png?url';
import type { AppIcon } from '../../../shared/contracts/appearance';

const icons = import.meta.glob<string>('../../../../resources/app-icons/*.png', {
  eager: true,
  query: '?url',
  import: 'default',
});

export function appIconUrl(id: AppIcon): string {
  return id === 'default'
    ? original
    : (icons[`../../../../resources/app-icons/${id}.png`] ?? original);
}
