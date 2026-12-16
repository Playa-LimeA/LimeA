import { useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { GameCharacterOption } from '../../../../../../shared/contracts/game-center';
import type { MysteryMatchView } from '../../../../../../shared/games/mystery-script/view';
import { Modal } from './modal';

/** 线索弹窗：左边按幕排列的线索卡，右边是选中线索的大图和全文。 */
export function CluesModal({ view, onClose }: { view: MysteryMatchView; onClose: () => void }) {
  const { t } = useTranslation();
  const ordered = [...view.clues].reverse();
  const [selected, setSelected] = useState(ordered[0]?.id ?? null);
  const clue = view.clues.find((item) => item.id === selected);
  return (
    <Modal
      className={ordered.length ? 'ms-clues-modal' : 'ms-clues-modal-empty'}
      label={t('gameCenter.mysteryScript.clues')}
      onClose={onClose}
    >
      {ordered.length === 0 ? (
        <p className="ms-muted ms-modal-empty">{t('gameCenter.mysteryScript.noClues')}</p>
      ) : (
        <div className="ms-clues-layout">
          <ul className="ms-clue-grid">
            {ordered.map((item) => (
              <li key={item.id}>
                <button
                  aria-pressed={item.id === selected}
                  className="ms-clue-card"
                  data-current={item.act === view.act.index || undefined}
                  onClick={() => setSelected(item.id)}
                  type="button"
                >
                  {item.image ? (
                    <span className="ms-clue-thumb">
                      <img alt="" draggable={false} src={item.image} />
                    </span>
                  ) : null}
                  <span className="ms-clue-id">{item.id}</span>
                  <span className="ms-clue-title">{item.title}</span>
                </button>
              </li>
            ))}
          </ul>
          {clue ? (
            <article className="ms-clue-detail">
              {clue.image ? <img alt="" draggable={false} src={clue.image} /> : null}
              <h3>
                <span className="ms-clue-id">{clue.id}</span> {clue.title}
              </h3>
              <p>{clue.text}</p>
            </article>
          ) : null}
        </div>
      )}
    </Modal>
  );
}

/** 关键角色：主持人和桌上的每个人物。剧本格式以后加了 NPC 再补进来。 */
export function RolesModal({
  view,
  characters,
  onClose,
}: {
  view: MysteryMatchView;
  characters: GameCharacterOption[];
  onClose: () => void;
}) {
  const { t } = useTranslation();
  return (
    <Modal
      className="ms-roles-modal"
      label={t('gameCenter.mysteryScript.keyRoles')}
      onClose={onClose}
    >
      <ul className="ms-role-list">
        <li className="ms-role-row">
          <span className="ms-role-portrait">
            {view.script.hostPortrait ? (
              <img alt="" draggable={false} src={view.script.hostPortrait} />
            ) : null}
          </span>
          <span className="ms-role-text">
            <strong>{view.script.hostName}</strong>
            <span className="ms-muted">{t('gameCenter.mysteryScript.host')}</span>
          </span>
        </li>
        {view.seats.map((seat) => {
          const character = characters.find((item) => item.characterId === seat.characterId);
          const image = seat.portrait ?? character?.avatar ?? null;
          return (
            <li className="ms-role-row" key={seat.id}>
              <span className="ms-role-portrait" style={{ borderColor: seat.color }}>
                {image ? <img alt="" draggable={false} src={image} /> : null}
              </span>
              <span className="ms-role-text">
                <strong>{seat.roleName}</strong>
                <span className="ms-muted">
                  {seat.id === view.userSeat
                    ? t('gameCenter.mysteryScript.playedByYou')
                    : t('gameCenter.mysteryScript.playedBy', { name: seat.name })}
                  {seat.modelLabel ? ` · ${seat.modelLabel}` : ''}
                </span>
              </span>
            </li>
          );
        })}
      </ul>
    </Modal>
  );
}
