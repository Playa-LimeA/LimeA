import { useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';

export interface TeamModelPicker {
  settings: ModelSettingsView;
  vendors: ModelServiceVendor[];
  pending: boolean;
  select: (profileId: string, offeringId?: string) => Promise<void>;
  openSettings: () => void;
}

export function useTeamModelPicker(
  services: DesktopApi,
  active: boolean,
  openSettings: () => void,
  onSelected?: (settings: ModelSettingsView) => void,
) {
  const [catalog, setCatalog] = useState<{
    settings: ModelSettingsView;
    vendors: ModelServiceVendor[];
  }>();
  const [loading, setLoading] = useState(true);
  const [selecting, setSelecting] = useState(false);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const writing = useRef(false);
  useEffect(() => {
    if (!active) return;
    let current = true;
    setLoading(true);
    setFailed(false);
    void Promise.all([services.getModelSettings(), services.listModelServices()])
      .then(([settings, vendors]) => {
        if (current) setCatalog({ settings, vendors });
      })
      .catch(() => {
        if (current) setFailed(true);
      })
      .finally(() => {
        if (current) setLoading(false);
      });
    return () => {
      current = false;
    };
  }, [services, active, revision]);
  async function select(profileId: string, offeringId?: string) {
    if (writing.current || loading) throw new Error('model-settings-save-pending');
    writing.current = true;
    setSelecting(true);
    try {
      const settings = await services.selectModelProfile(profileId, offeringId);
      setCatalog((old) => old && { ...old, settings });
      onSelected?.(settings);
    } finally {
      writing.current = false;
      setSelecting(false);
    }
  }
  return {
    picker: catalog && { ...catalog, select, openSettings, pending: loading || selecting },
    failed,
    retry: () => setRevision((value) => value + 1),
  };
}
