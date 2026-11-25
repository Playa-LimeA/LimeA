import { createContext, useCallback, useContext, useRef, useState, type ReactNode } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { Workspace } from '../../../../shared/contracts/workspaces';

interface ProjectChoice {
  workspace: Workspace | null;
  saving: boolean;
  error: 'load' | 'save' | null;
}

const emptyChoice: ProjectChoice = {
  workspace: null,
  saving: false,
  error: null,
};

interface TeamWorkProject {
  choices: ReadonlyMap<string, ProjectChoice>;
  current: (characterId: string) => ProjectChoice | undefined;
  refresh: (characterId: string) => Promise<void>;
  select: (characterId: string, workspaceId: string | null) => Promise<void>;
  invalidate: (workspaceId: string) => void;
}

const Context = createContext<TeamWorkProject | null>(null);

export function TeamWorkProjectProvider({
  services,
  children,
}: {
  services: DesktopApi;
  children: ReactNode;
}) {
  const [choices, setChoices] = useState<TeamWorkProject['choices']>(() => new Map());
  const latest = useRef(choices);
  const requests = useRef(new Map<string, Set<string>>());
  const publish = useCallback((characterId: string, choice: ProjectChoice) => {
    latest.current = new Map(latest.current).set(characterId, choice);
    setChoices(latest.current);
  }, []);
  const update = useCallback(
    async (
      characterId: string,
      operation: 'load' | 'save',
      request: () => Promise<Workspace | null>,
    ) => {
      if (requests.current.has(characterId)) return;
      const invalidated = new Set<string>();
      requests.current.set(characterId, invalidated);
      const previous = latest.current.get(characterId) ?? emptyChoice;
      publish(characterId, { ...previous, saving: true, error: null });
      try {
        const result = await request();
        const workspace = result && !invalidated.has(result.workspaceId) ? result : null;
        const current = latest.current.get(characterId)!;
        // 普通刷新保留同一次项目选择，改选后旧草稿的临时权限随之失效。
        publish(characterId, {
          workspace:
            workspace?.workspaceId === current.workspace?.workspaceId &&
            workspace?.revision === current.workspace?.revision
              ? current.workspace
              : workspace,
          saving: false,
          error: null,
        });
      } catch {
        publish(characterId, {
          workspace: latest.current.get(characterId)?.workspace ?? null,
          saving: false,
          error: operation,
        });
      } finally {
        requests.current.delete(characterId);
      }
    },
    [publish],
  );
  const refresh = useCallback(
    (characterId: string) =>
      update(characterId, 'load', () => services.getTeamWorkProject(characterId)),
    [services, update],
  );

  return (
    <Context.Provider
      value={{
        choices,
        current: (characterId) => latest.current.get(characterId),
        refresh,
        select: (characterId, workspaceId) =>
          update(characterId, 'save', () =>
            services.setTeamWorkProject({ characterId, workspaceId }),
          ),
        invalidate(workspaceId) {
          for (const invalidated of requests.current.values()) invalidated.add(workspaceId);
          for (const [characterId, choice] of latest.current) {
            if (choice.workspace?.workspaceId === workspaceId)
              publish(characterId, { ...choice, workspace: null });
          }
        },
      }}
    >
      {children}
    </Context.Provider>
  );
}

export function useTeamWorkProject() {
  const project = useContext(Context);
  if (!project) throw new Error('Missing TeamWorkProjectProvider');
  return project;
}
