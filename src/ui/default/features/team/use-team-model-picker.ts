import { useEffect, useRef, useState } from 'react';
import type { DesktopApi } from '../../../../shared/contracts/app';
import type { ModelServiceVendor, ModelSettingsView } from '../../../../shared/contracts/chat';
import type { TeamReplyModelSelection } from '../../../../shared/contracts/team-direct';
import { canCallModelProfile } from '../../../../shared/models/model-endpoint';

export interface TeamModelPicker {
  settings: ModelSettingsView;
  vendors: ModelServiceVendor[];
  pending: boolean;
  isSaving: () => boolean;
  followsDefault: boolean;
  select: (profileId: string, offeringId?: string) => Promise<void>;
  followDefault: () => Promise<void>;
  openSettings: () => void;
}

export function useTeamModelPicker(
  services: DesktopApi,
  active: boolean,
  characterId: string,
  openSettings: () => void,
) {
  const [catalog, setCatalog] = useState<{
    characterId: string;
    settings: ModelSettingsView;
    vendors: ModelServiceVendor[];
    fixed: TeamReplyModelSelection | null;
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
    void Promise.all([
      services.getModelSettings(),
      services.listModelServices(),
      services.teamReplyModel({ op: 'get', characterId }),
    ])
      .then(([settings, vendors, fixed]) => {
        if (current) setCatalog({ characterId, settings, vendors, fixed });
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
  }, [services, active, characterId, revision]);
  async function save(selection: TeamReplyModelSelection | null) {
    if (writing.current || loading) throw new Error('model-settings-save-pending');
    writing.current = true;
    setSelecting(true);
    try {
      const fixed = await services.teamReplyModel({ op: 'set', characterId, selection });
      setCatalog((old) => (old?.characterId === characterId ? { ...old, fixed } : old));
    } finally {
      writing.current = false;
      setSelecting(false);
    }
  }
  let picker: TeamModelPicker | undefined;
  if (catalog?.characterId === characterId) {
    const { fixed, settings, vendors } = catalog;
    const profile = settings.profiles.find((entry) => entry.profileId === fixed?.profileId);
    const channel = vendors
      .flatMap((vendor) => vendor.channels)
      .find((entry) => entry.providerId === profile?.providerId);
    picker = {
      vendors,
      settings: fixed
        ? {
            ...settings,
            activeProfileId: fixed.profileId,
            offeringId: fixed.offeringId,
            configured: !!profile && canCallModelProfile(profile, channel, fixed.offeringId),
          }
        : settings,
      pending: loading || selecting,
      isSaving: () => writing.current,
      followsDefault: !fixed,
      select: (profileId, offeringId) => {
        const selected =
          offeringId ??
          settings.profiles.find((entry) => entry.profileId === profileId)?.defaultOfferingId;
        if (!selected) return Promise.reject(new Error('model-not-configured'));
        return save({ profileId, offeringId: selected });
      },
      followDefault: () => save(null),
      openSettings,
    };
  }
  return {
    picker,
    failed,
    retry: () => setRevision((value) => value + 1),
  };
}
