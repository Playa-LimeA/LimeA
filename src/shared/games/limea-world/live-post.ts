import type { World, Role } from './world.ts';

export function publicPost(
  w: Pick<World, 'company' | 'rivals'>,
  post: World['posts'][number],
  i: number,
  t: (role: Role) => string,
) {
  const { day, channel, text, author } = post;
  const common = { id: 'live-' + i, site: channel, day };
  if (post.title)
    return {
      ...common,
      title: post.title,
      author: w.company,
      mine: true,
      body: text,
    };
  const mine = author === 'product' || author === 'studio' || author === 'growth';
  const rival =
    author === 'rivalA' || author === 'rivalB'
      ? w.rivals[author === 'rivalA' ? 0 : 1]?.name
      : undefined;
  const by = mine ? w.company : (rival ?? t(author));
  const clean = (text.startsWith(by + ' · ') ? text.slice(by.length + 3) : text).trim();
  const headline = clean.split(/[。？！\n]/, 1)[0]?.trim() || clean;
  const title = headline.length > 38 ? headline.slice(0, 37) + '…' : headline;
  return {
    ...common,
    title,
    author: by,
    mine,
    body: clean,
  };
}
