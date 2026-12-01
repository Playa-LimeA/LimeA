import {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type RefObject,
} from 'react';
import { createPortal } from 'react-dom';
import { useTranslation } from 'react-i18next';
import type { TeamOfficeSnapshot } from '@limea/plugin-api/browser';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { TeamOfficeSnapshot as OfficeRoster } from '../../../../shared/contracts/team-office';
import type { ChatEvent } from '../../../../shared/contracts/chat';
import type { TeamOfficePanelView } from '../../../../plugins/renderer/use-team-office-panels';
import { PluginTeamOfficePanel } from '../../../../plugins/renderer/team-office-panel';
import type { TeamCompany } from './team-company-store';

const refreshIntervalMs = 12_000;

function activityChanged(event: ChatEvent) {
  if (event.type === 'message-stream') {
    return event.chunks.some(
      (chunk) =>
        chunk.type === 'start' ||
        chunk.type === 'finish' ||
        chunk.type === 'tool-input-available' ||
        chunk.type === 'tool-approval-request' ||
        chunk.type === 'tool-output-available' ||
        chunk.type === 'tool-output-error' ||
        chunk.type === 'tool-output-denied',
    );
  }
  return event.type !== 'output-delta' && event.type !== 'team-skills-changed';
}

/** Keep the plugin instance when narrow-screen navigation removes the resizable panel. */
export function TeamOfficeSurface({
  panel,
  company,
  services,
  avatarUrl,
  slot,
  refreshRef,
  onNavigate,
}: {
  panel: TeamOfficePanelView;
  company: TeamCompany;
  services: DesktopApi;
  avatarUrl: string | null;
  slot: HTMLDivElement | null;
  refreshRef: RefObject<(() => void) | null>;
  onNavigate: (characterId: string, isCurrent: () => boolean) => Promise<boolean>;
}) {
  const { t } = useTranslation('shell');
  const [container] = useState(() => {
    const element = document.createElement('div');
    element.className = 'team-office-content';
    return element;
  });
  const [visible, setVisible] = useState(document.visibilityState !== 'hidden');
  const active = !!slot && visible && panel.verified;
  const [data, setData] = useState<OfficeRoster | 'failed' | null>(null);
  const acceptSnapshot = useCallback((next: OfficeRoster) => {
    setData((previous) => {
      if (
        !previous ||
        previous === 'failed' ||
        previous.activityState !== next.activityState ||
        previous.seatsUnavailable !== next.seatsUnavailable ||
        previous.members.length !== next.members.length
      )
        return next;
      const unchanged = previous.members.every((old, index) => {
        const member = next.members[index]!;
        return (
          old.characterId === member.characterId &&
          old.name === member.name &&
          old.avatarUrl === member.avatarUrl &&
          old.seatIndex === member.seatIndex &&
          old.isAssistant === member.isAssistant &&
          old.activity === member.activity
        );
      });
      return unchanged ? previous : next;
    });
  }, []);
  const navigation = useRef<symbol | null>(null);
  useLayoutEffect(() => {
    if (!active) navigation.current = null;
  }, [active]);
  useLayoutEffect(() => {
    if (!slot) return;
    slot.append(container);
    return () => {
      navigation.current = null;
      container.remove();
    };
  }, [slot, container]);
  useEffect(() => {
    const visibility = () => {
      if (document.visibilityState === 'hidden') navigation.current = null;
      setVisible(document.visibilityState !== 'hidden');
    };
    document.addEventListener('visibilitychange', visibility);
    visibility();
    return () => document.removeEventListener('visibilitychange', visibility);
  }, []);

  // 名册变化或可见性恢复时保留上一份快照，避免闪回加载态；只有换了服务来源才清空。
  useEffect(() => {
    setData(null);
  }, [services]);

  useEffect(() => {
    if (!active) return;
    let alive = true;
    let running = false;
    let pending = false;
    let debounce: number | undefined;
    const canRead = () => alive && document.visibilityState !== 'hidden';
    const refresh = async () => {
      if (!canRead()) return;
      if (running) {
        pending = true;
        return;
      }
      running = true;
      do {
        pending = false;
        try {
          const result = await services.getTeamOfficeSnapshot();
          if (canRead()) acceptSnapshot(result);
        } catch {
          if (canRead()) setData('failed');
        }
      } while (pending && canRead());
      running = false;
    };
    refreshRef.current = () => void refresh();
    const unsubscribe = services.onChatEvent((event) => {
      if (!activityChanged(event) || debounce !== undefined) return;
      debounce = window.setTimeout(() => {
        debounce = undefined;
        void refresh();
      }, 160);
    });
    const interval = window.setInterval(() => void refresh(), refreshIntervalMs);
    void refresh();
    return () => {
      alive = false;
      refreshRef.current = null;
      window.clearTimeout(debounce);
      window.clearInterval(interval);
      unsubscribe();
    };
  }, [active, company.memberIds, company.assistantMemberId, services, refreshRef, acceptSnapshot]);

  const selfAvatar = panel.verified && panel.readsSelfAvatar ? avatarUrl : undefined;
  const snapshot = useMemo<TeamOfficeSnapshot>(() => {
    const profile = selfAvatar === undefined ? {} : { selfAvatar };
    if (!data || data === 'failed') {
      const state = data === 'failed' ? 'failed' : 'loading';
      return {
        ...profile,
        companyName: company.name,
        rosterState: state,
        activityState: state,
        members: [],
      };
    }
    return {
      ...profile,
      companyName: company.name,
      rosterState: 'ready',
      activityState: data.activityState,
      ...(data.seatsUnavailable ? { seatsUnavailable: true } : {}),
      members: data.members.map(
        ({ characterId, name, avatarUrl, seatIndex, isAssistant, activity }) => ({
          characterId,
          name,
          avatar: avatarUrl,
          seatIndex,
          isAssistant,
          activity,
        }),
      ),
    };
  }, [company.name, data, selfAvatar]);

  async function openMember(characterId: string, signal: AbortSignal) {
    const request = Symbol();
    navigation.current = request;
    const isCurrent = () =>
      navigation.current === request &&
      !signal.aborted &&
      container.isConnected &&
      document.visibilityState !== 'hidden';
    if (!isCurrent()) return false;
    try {
      const fresh = await services.getTeamOfficeSnapshot();
      if (!isCurrent()) return false;
      acceptSnapshot(fresh);
      if (!fresh.members.some((member) => member.characterId === characterId)) return false;
      return await onNavigate(characterId, isCurrent);
    } catch {
      return false;
    }
  }

  return createPortal(
    <>
      <PluginTeamOfficePanel
        panel={panel}
        active={active}
        snapshot={snapshot}
        onOpenMember={openMember}
      />
      {data !== 'failed' && data?.seatsUnavailable && (
        <p className="team-office-seats-note" role="status">
          {t('pluginPanels.seatsUnavailable')}
        </p>
      )}
      {(data === 'failed' || data?.activityState === 'failed' || data?.seatsUnavailable) && (
        <button
          type="button"
          className="team-note-button team-office-retry"
          onClick={() => refreshRef.current?.()}
        >
          {t('pluginPanels.retry')}
        </button>
      )}
    </>,
    container,
  );
}
