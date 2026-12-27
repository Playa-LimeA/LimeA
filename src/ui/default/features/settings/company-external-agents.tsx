import { useEffect, useId, useState } from 'react';
import { ChevronRight, Terminal } from 'lucide-react';
import { useTranslation } from 'react-i18next';
import { ScrapbookIcon } from '../../components/scrapbook-icon';
import type { DesktopApi } from '../../../../shared/contracts/app';
import {
  EXTERNAL_AGENTS,
  type ExternalAgentId,
  type ExternalAgentStatus,
} from '../../../../shared/contracts/external-agents';
import antigravity from '../../assets/model-vendors/antigravity-color.svg?url';
import claudeCode from '../../assets/model-vendors/claudecode-color.svg?url';
import codex from '../../assets/model-vendors/codex-color.svg?url';
import cursor from '../../assets/model-vendors/cursor.svg?url';
import deepseek from '../../assets/model-vendors/deepseek-color.svg?url';
import openCode from '../../assets/model-vendors/opencode.svg?url';
import qwenCode from '../../assets/model-vendors/qwen-code.svg?url';
import { BrandIcon, type BrandIconAsset } from '../../components/brand-icon';
import { Button } from '../../components/ui/button';

const externalAgentIcons: Record<ExternalAgentId, BrandIconAsset> = {
  deepseek: { src: deepseek },
  codex: { src: codex },
  claude: { src: claudeCode },
  antigravity: { src: antigravity },
  cursor: { src: cursor, monochrome: true },
  opencode: { src: openCode, monochrome: true },
  qwen: { src: qwenCode },
};

export function CompanyExternalAgents({ onOpen }: { onOpen: (engine: ExternalAgentId) => void }) {
  const { t } = useTranslation('shell');
  const kindId = useId();
  return (
    <>
      <h2 className="settings-preference-heading">
        <ScrapbookIcon name="terminal" fallback={Terminal} aria-hidden="true" />
        {t('chat.team.externalAgents.title')}
      </h2>
      <div className="settings-preference-group company-external-agent-list">
        {EXTERNAL_AGENTS.map(({ id, name }) => (
          <button
            key={id}
            type="button"
            className="company-overview-row"
            aria-label={name}
            aria-describedby={`${kindId}-${id}`}
            onClick={() => onOpen(id)}
          >
            <BrandIcon asset={externalAgentIcons[id]} size="var(--ui-icon-md)" />
            <strong>{name}</strong>
            <span id={`${kindId}-${id}`} className="company-external-agent-kind">
              CLI
            </span>
            <ChevronRight className="company-overview-chevron" aria-hidden="true" />
          </button>
        ))}
      </div>
    </>
  );
}

type AgentOperation = 'refresh' | 'choose' | 'clear';

export function CompanyExternalAgentDetails({
  engine,
  services,
}: {
  engine: ExternalAgentId;
  services: DesktopApi;
}) {
  const { t } = useTranslation('shell');
  const [status, setStatus] = useState<ExternalAgentStatus | null>(null);
  const [pending, setPending] = useState<'load' | AgentOperation | null>('load');
  const [failed, setFailed] = useState(false);
  const name = EXTERNAL_AGENTS.find(({ id }) => id === engine)?.name ?? engine;
  useEffect(() => {
    let active = true;
    services
      .getExternalAgents()
      .then(
        (snapshots) => {
          if (!active) return;
          const snapshot = snapshots.find((item) => item.engine === engine);
          setStatus(snapshot ?? null);
          setFailed(!snapshot);
        },
        () => {
          if (active) setFailed(true);
        },
      )
      .finally(() => {
        if (active) setPending(null);
      });
    return () => {
      active = false;
    };
  }, [engine, services]);

  async function update(operation: AgentOperation) {
    if (pending) return;
    setPending(operation);
    setFailed(false);
    try {
      const next =
        operation === 'choose'
          ? await services.chooseExternalAgentExecutable(engine)
          : operation === 'clear'
            ? await services.clearExternalAgentExecutable(engine)
            : await services.refreshExternalAgent(engine);
      if (next?.engine === engine) setStatus(next);
    } catch {
      setFailed(true);
    } finally {
      setPending(null);
    }
  }

  return (
    <>
      <header className="settings-page-header">
        <h1>{name}</h1>
        <p>{t('chat.team.externalAgents.help')}</p>
      </header>
      <div className="settings-preference-group" aria-busy={pending !== null}>
        <div className="command-setting-row">
          <div>
            <h3>{t('chat.team.externalAgents.status')}</h3>
            <p>
              {pending === 'load' || pending === 'refresh'
                ? t('chat.team.externalAgents.loading')
                : t(`chat.team.externalAgents.availability.${status?.availability ?? 'unchecked'}`)}
            </p>
          </div>
        </div>
        <div className="command-setting-row">
          <div>
            <h3>{t('chat.team.externalAgents.path')}</h3>
            <p>{status?.executable ?? t('chat.team.externalAgents.noPath')}</p>
          </div>
          <Button
            type="button"
            variant="outline"
            size="sm"
            disabled={pending !== null}
            onClick={() => void update('choose')}
          >
            {t('chat.team.externalAgents.choose')}
          </Button>
        </div>
        <div className="command-setting-row">
          <div>
            <h3>{t('chat.team.externalAgents.version')}</h3>
            <p>{status?.version ?? t('chat.team.externalAgents.unknownVersion')}</p>
          </div>
        </div>
        <div className="command-setting-row">
          <div>
            <h3>{t('chat.team.externalAgents.signIn')}</h3>
            <p>
              {t(`chat.team.externalAgents.authentication.${status?.authentication ?? 'unknown'}`)}
            </p>
          </div>
        </div>
      </div>
      {failed && (
        <p className="team-company-error" role="alert">
          {t('chat.team.externalAgents.operationFailed')}
        </p>
      )}
      <div className="company-external-agent-actions">
        {status?.configured && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            disabled={pending !== null}
            onClick={() => void update('clear')}
          >
            {t('chat.team.externalAgents.clear')}
          </Button>
        )}
        <Button
          type="button"
          variant="outline"
          size="sm"
          disabled={pending !== null}
          onClick={() => void update('refresh')}
        >
          {t('chat.team.externalAgents.refresh')}
        </Button>
      </div>
    </>
  );
}
