import type { ShopWorld } from '../../../../../../../shared/games/limea-world/commerce';
import type { Command } from '../../../../../../../shared/games/limea-world/world';

export type CommerceDesk = {
  w: ShopWorld;
  act: (cmd: Command) => Promise<boolean>;
  disabled: boolean;
};
export type CommercePageProps = { desk: CommerceDesk; host: string; go: (host: string) => void };
