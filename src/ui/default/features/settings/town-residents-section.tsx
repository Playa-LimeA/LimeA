import { ScrapbookIcon } from '../../components/scrapbook-icon';
import { useEffect, useRef, useState } from 'react';
import { Users } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { z } from 'zod';
import {
  BLANK_CHARACTER_ID,
  type CharacterLibraryApi,
  type CharacterSummary,
} from '../../../../shared/contracts/character-library';
import type { PluginManagementApi } from '../../../../shared/contracts/plugin-management';
import { CharacterAvatar, characterAvatarUrl } from '../../components/character-avatar';
import { Button } from '../../components/ui/button';
import { Input } from '../../components/ui/input';

const rosterSchema = z.object({
  revision: z.int().nonnegative(),
  residents: z.array(z.object({ characterId: z.string(), name: z.string() })),
  conflict: z.literal(true).optional(),
});
type Roster = z.infer<typeof rosterSchema>;

export function TownResidentsSection({
  services,
}: {
  services: Pick<PluginManagementApi, 'pluginCommand'> &
    Pick<CharacterLibraryApi, 'characterLibrary'>;
}) {
  const { t } = useTranslation('shell');
  const [characters, setCharacters] = useState<CharacterSummary[]>([]);
  const [roster, setRoster] = useState<Roster>();
  const [selected, setSelected] = useState<Set<string>>(new Set());
  const [query, setQuery] = useState('');
  const [retry, setRetry] = useState(0);
  const [loading, setLoading] = useState(true);
  const [saving, setSaving] = useState(false);
  const [feedback, setFeedback] = useState<'saved' | 'conflict' | 'loadFailed' | 'saveFailed'>();
  const lifetime = useRef<AbortController>(undefined);

  function applyRoster(value: Roster) {
    setRoster(value);
    setSelected(new Set(value.residents.map(({ characterId }) => characterId)));
  }

  useEffect(() => {
    const controller = new AbortController();
    lifetime.current = controller;
    setLoading(true);
    setSaving(false);
    setFeedback(undefined);
    void Promise.all([
      services.characterLibrary({ type: 'list' }),
      services.pluginCommand({ pluginId: 'chat.town', method: 'list-town-residents' }),
    ])
      .then(([library, reply]) => {
        if (controller.signal.aborted) return;
        const value = rosterSchema.parse(reply.result);
        setCharacters(library.filter(({ characterId }) => characterId !== BLANK_CHARACTER_ID));
        applyRoster(value);
      })
      .catch(() => {
        if (!controller.signal.aborted) setFeedback('loadFailed');
      })
      .finally(() => {
        if (!controller.signal.aborted) setLoading(false);
      });
    return () => controller.abort();
  }, [services, retry]);

  const dirty =
    roster &&
    (selected.size !== roster.residents.length ||
      roster.residents.some(({ characterId }) => !selected.has(characterId)));

  async function save() {
    const signal = lifetime.current?.signal;
    if (!roster || saving || !dirty || !signal || signal.aborted) return;
    setSaving(true);
    setFeedback(undefined);
    try {
      const reply = await services.pluginCommand({
        pluginId: 'chat.town',
        method: 'set-town-residents',
        payload: { revision: roster.revision, characterIds: [...selected] },
      });
      if (signal.aborted) return;
      const value = rosterSchema.parse(reply.result);
      applyRoster(value);
      if (value.conflict) {
        setFeedback('conflict');
        const library = await services.characterLibrary({ type: 'list' }).catch(() => null);
        if (!signal.aborted && library) {
          setCharacters(library.filter(({ characterId }) => characterId !== BLANK_CHARACTER_ID));
        }
      } else {
        setFeedback('saved');
      }
    } catch {
      if (!signal.aborted) setFeedback('saveFailed');
    } finally {
      if (!signal.aborted) setSaving(false);
    }
  }

  const filter = query.trim().toLocaleLowerCase();
  const visible = characters.filter(({ name }) => name.toLocaleLowerCase().includes(filter));
  const messages = {
    saved: t('pluginDetail.townResidentsSaved'),
    conflict: t('pluginDetail.townResidentsConflict'),
    loadFailed: t('pluginDetail.townResidentsLoadFailed'),
    saveFailed: t('pluginDetail.townResidentsSaveFailed'),
  };

  return (
    <section className="plugin-detail-permission town-residents" aria-labelledby="town-residents">
      <h2 id="town-residents">
        <ScrapbookIcon name="characters" fallback={Users} />
        {t('pluginDetail.townResidents')}
      </h2>
      <p className="plugin-detail-note">{t('pluginDetail.townResidentsHint')}</p>
      {loading && <p role="status">{t('pluginDetail.townResidentsLoading')}</p>}
      {feedback && <p role={feedback === 'saved' ? 'status' : 'alert'}>{messages[feedback]}</p>}
      {(feedback === 'loadFailed' || feedback === 'saveFailed' || feedback === 'conflict') && (
        <Button disabled={saving} variant="outline" onClick={() => setRetry((value) => value + 1)}>
          {t('pluginDetail.townResidentsRetry')}
        </Button>
      )}
      {!loading && roster && feedback !== 'loadFailed' && (
        <>
          {characters.length > 0 ? (
            <>
              <Input
                type="search"
                aria-label={t('pluginDetail.townResidentsSearch')}
                placeholder={t('pluginDetail.townResidentsSearch')}
                value={query}
                onChange={(event) => setQuery(event.currentTarget.value)}
              />
              <ul className="town-residents-options">
                {visible.map((character) => (
                  <li key={character.characterId}>
                    <label>
                      <CharacterAvatar
                        src={characterAvatarUrl({ mode: 'custom', avatar: character.avatar })}
                        className="town-residents-avatar"
                      />
                      <span>{character.name}</span>
                      <input
                        type="checkbox"
                        checked={selected.has(character.characterId)}
                        disabled={saving}
                        onChange={(event) => {
                          const checked = event.currentTarget.checked;
                          setFeedback(undefined);
                          setSelected((previous) => {
                            const next = new Set(previous);
                            if (checked) next.add(character.characterId);
                            else next.delete(character.characterId);
                            return next;
                          });
                        }}
                      />
                    </label>
                  </li>
                ))}
              </ul>
              {visible.length === 0 && <p>{t('pluginDetail.townResidentsNoMatches')}</p>}
            </>
          ) : (
            <p>{t('pluginDetail.townResidentsNoCharacters')}</p>
          )}
          <Button disabled={!dirty || saving} onClick={() => void save()}>
            {t('pluginDetail.townResidentsSave')}
          </Button>
        </>
      )}
    </section>
  );
}
