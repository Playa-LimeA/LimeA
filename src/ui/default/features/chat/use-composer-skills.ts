import { useEffect, useState } from 'react';
import type { SkillsApi, SkillView } from '../../../../shared/contracts/skills';

/** The menu refreshes the existing directory once per opening; drafts own no skill cache. */
export function useComposerSkills(services: SkillsApi | undefined, open: boolean) {
  const [attempt, retry] = useState(0);
  const [state, setState] = useState<{ skills: SkillView[]; failed: boolean; loading: boolean }>({
    skills: [],
    failed: false,
    loading: false,
  });
  useEffect(() => {
    if (!services || !open) return;
    let current = true;
    setState({ skills: [], failed: false, loading: true });
    void services
      .getSkills()
      .then((view) => {
        if (current)
          setState({
            skills: view.skills,
            failed: view.warnings.some((warning) => warning.code === 'skill-scan-incomplete'),
            loading: false,
          });
      })
      .catch(() => {
        if (current) setState({ skills: [], failed: true, loading: false });
      });
    return () => {
      current = false;
    };
  }, [services, open, attempt]);
  return { ...state, retry: () => retry((value) => value + 1) };
}
