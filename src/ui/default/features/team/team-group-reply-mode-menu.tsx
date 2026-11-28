import { useState } from 'react';
import { Check, ChevronDown } from 'lucide-react';
import { DropdownMenu } from 'radix-ui';
import { useTranslation } from 'react-i18next';
import {
  teamGroupDefaultMemberIds,
  type TeamGroupReplyMode,
} from '../../../../shared/contracts/team-group';
import { TeamAvatar, type TeamPerson } from './team-conversations';

export function TeamGroupReplyModeMenu({
  mode,
  members,
  eligibleMemberIds,
  disabled,
  onChange,
}: {
  mode: TeamGroupReplyMode;
  members: (TeamPerson & { position?: string })[];
  eligibleMemberIds: string[];
  disabled: boolean;
  onChange: (mode: TeamGroupReplyMode) => void;
}) {
  const { t } = useTranslation('shell');
  const [open, setOpen] = useState(false);
  const labels = {
    mentions: t('chat.team.groupChat.modeMentions'),
    everyone: t('chat.team.groupChat.modeEveryone'),
    auto: t('chat.team.groupChat.modeAuto'),
  };
  const leadId =
    mode.kind === 'member' ? teamGroupDefaultMemberIds(mode, eligibleMemberIds)[0] : undefined;
  const lead = members.find((member) => member.id === leadId);
  const value = mode.kind === 'member' ? 'member:' + (mode.memberId ?? leadId ?? '') : mode.kind;
  const label =
    mode.kind === 'member'
      ? lead
        ? t('chat.team.groupChat.modeMemberName', { name: lead.name })
        : t('chat.team.groupChat.modeMember')
      : labels[mode.kind];

  function change(selection: string) {
    if (disabled || selection === value) return;
    setOpen(false);
    if (selection === 'mentions' || selection === 'everyone') onChange({ kind: selection });
    else if (selection === 'auto')
      onChange({ kind: 'auto', ...(leadId ? { fallbackMemberId: leadId } : {}) });
    else {
      const member = members.find((item) => 'member:' + item.id === selection);
      if (member) onChange({ kind: 'member', memberId: member.id });
    }
  }

  return (
    <DropdownMenu.Root
      modal={false}
      open={open && !disabled}
      onOpenChange={(next) => setOpen(next && !disabled)}
    >
      <DropdownMenu.Trigger asChild>
        <button
          type="button"
          className="ui-select-trigger"
          aria-label={t('chat.team.groupChat.replyMode', { mode: label })}
          aria-disabled={disabled || undefined}
        >
          <span className="ui-select-value">{label}</span>
          <ChevronDown size={14} aria-hidden="true" />
        </button>
      </DropdownMenu.Trigger>
      <DropdownMenu.Portal>
        <DropdownMenu.Content
          className="ui-select-content team-group-mode-menu"
          side="bottom"
          align="start"
          sideOffset={6}
          collisionPadding={8}
        >
          <DropdownMenu.RadioGroup value={value} onValueChange={change}>
            {Object.entries(labels).map(([value, title]) => (
              <DropdownMenu.RadioItem className="ui-select-item" key={value} value={value}>
                <span className="ui-select-item-label">{title}</span>
                <DropdownMenu.ItemIndicator className="ui-select-item-indicator">
                  <Check size={14} aria-hidden="true" />
                </DropdownMenu.ItemIndicator>
              </DropdownMenu.RadioItem>
            ))}
            {members.length > 0 && (
              <>
                <DropdownMenu.Separator className="team-group-mode-separator" />
                <DropdownMenu.Label className="team-group-mode-label">
                  {t('chat.team.groupChat.modeMember')}
                </DropdownMenu.Label>
                {members.map((member) => (
                  <DropdownMenu.RadioItem
                    className="ui-select-item"
                    key={member.id}
                    value={'member:' + member.id}
                  >
                    <TeamAvatar people={[member]} />
                    <span className="ui-select-item-label">
                      {member.name}
                      {member.position &&
                      members.some((other) => other.id !== member.id && other.name === member.name)
                        ? ' · ' + member.position
                        : ''}
                    </span>
                    <DropdownMenu.ItemIndicator className="ui-select-item-indicator">
                      <Check size={14} aria-hidden="true" />
                    </DropdownMenu.ItemIndicator>
                  </DropdownMenu.RadioItem>
                ))}
              </>
            )}
          </DropdownMenu.RadioGroup>
        </DropdownMenu.Content>
      </DropdownMenu.Portal>
    </DropdownMenu.Root>
  );
}
