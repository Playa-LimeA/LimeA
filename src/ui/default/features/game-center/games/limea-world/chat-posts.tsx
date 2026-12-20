import { ArrowUpRight, FileText, Images } from 'lucide-react';
import {
  postAssetIds,
  postAssets,
  type AssetSelection,
  type PostAssetId,
} from '../../../../../../shared/games/limea-world/post-assets';
import type { World } from '../../../../../../shared/games/limea-world/world';
import { sites } from './internet/browser';
import { postImage } from './internet/post-image';
import { useWords } from './panels';

// 只替换按钮加入的配图指令，保留正文中提到的其他角色名。
export function withAsset(draft: string, id: PostAssetId | null, t: ReturnType<typeof useWords>) {
  const prefix = id ? t('chatAssetPrefix', { id }) : '';
  if (!draft.trim()) return prefix;
  const suffix = id ? t('chatAssetSuffix', { id }) : '';
  for (const previous of postAssetIds) {
    const start = t('chatAssetPrefix', { id: previous });
    if (draft.startsWith(start)) return prefix + draft.slice(start.length);
    const end = t('chatAssetSuffix', { id: previous });
    if (draft.endsWith(end)) return draft.slice(0, -end.length) + suffix;
  }
  return draft + suffix;
}

export function AssetGallery({
  assets,
  disabled,
  select,
}: {
  assets: AssetSelection;
  disabled: boolean;
  select: (id: PostAssetId) => void;
}) {
  const t = useWords();
  const ids = [...new Set(assets.ids)].filter((id) => postAssetIds.includes(id));
  if (!ids.length) return null;
  return (
    <figure className="lw-chat-assets" data-prompts={assets.prompts}>
      <figcaption>
        <Images size={15} aria-hidden />
        {t(disabled ? 'chatAssets' : 'chatAssetHint')}
      </figcaption>
      {ids.map((id) => {
        const [title, prompt] = postAssets[id];
        return (
          <div key={id}>
            <button
              type="button"
              data-chat-asset={id}
              disabled={disabled}
              onClick={() => select(id)}
            >
              <img src={postImage({ assetId: id })} alt="" draggable={false} />
              <strong>{title}</strong>
              <small>{id}</small>
            </button>
            {assets.prompts && <p>{prompt}</p>}
          </div>
        );
      })}
    </figure>
  );
}

export function PostReceipt({
  post,
  index,
  open,
  pictures,
}: {
  post: World['posts'][number] | undefined;
  index: number;
  open: (index: number) => void;
  pictures: ReadonlyMap<string, string>;
}) {
  const t = useWords();
  if (!post?.title) return null;
  const image = postImage(post, pictures);
  return (
    <button className="lw-chat-post" data-chat-post={index} onClick={() => open(index)}>
      {image ? <img src={image} alt="" /> : <FileText size={24} aria-hidden />}
      <span>
        <small>{t('chatPostReceipt', { site: sites[post.channel].name })}</small>
        <strong>{post.title}</strong>
      </span>
      <ArrowUpRight size={16} aria-hidden />
    </button>
  );
}
