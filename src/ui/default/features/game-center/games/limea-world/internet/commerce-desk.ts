import type { ShopWorld } from '../../../../../../../shared/games/limea-world/commerce';
import type { Command } from '../../../../../../../shared/games/limea-world/world';
import type { staffingView } from '../staffing';

export type CommerceDesk = {
  w: ShopWorld;
  roster: ReturnType<typeof staffingView>;
  act: (cmd: Command) => Promise<boolean>;
  disabled: boolean;
};
export type CommercePageProps = { desk: CommerceDesk; host: string; go: (host: string) => void };
