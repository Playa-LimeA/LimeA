import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import type { DesktopApi } from '../../../../shared/contracts/app';
import { BLANK_CHARACTER_ID } from '../../../../shared/contracts/character-library';
import type { ChatMessage } from '../../../../shared/contracts/chat';
import { isTeamHostInput } from '../../../../shared/contracts/team-notice';
import type { TeamLetter } from '../../../../shared/contracts/team-messaging';
import type { TeamWorkTask } from '../../../../shared/contracts/team-work';
import { TeamAvatar, type TeamMessage, type TeamPerson } from './team-conversations';

export function useTeamLetters(services: DesktopApi, id: string, active: boolean) {
  const [letters, setLetters] = useState<TeamLetter[]>([]);
  const [failed, setFailed] = useState(false);
  const [revision, setRevision] = useState(0);
  const retry = useCallback(() => setRevision((n) => n + 1), []);
  useEffect(() => {
    if (!active) return;
    let current = true;
    let request = 0;
    function refresh() {
      const version = ++request;
      void services
        .listTeamLetters(id)
        .then((rows) => {
          if (current && version === request) {
            setLetters(rows);
            setFailed(false);
          }
        })
        .catch(() => {
          if (current && version === request) setFailed(true);
        });
    }
    const off = services.onChatEvent((event) => {
      if (
        event.type === 'team-letter-delivered' &&
        (event.recipientId === id || event.senderId === id)
      )
        refresh();
    });
    refresh();
    return () => {
      current = false;
      off();
    };
  }, [services, id, active, revision]);
  return { letters, failed, retry };
}

export function teamTranscript(
  history: ChatMessage[],
  letters: TeamLetter[],
  tasks: TeamWorkTask[],
): TeamMessage[] {
  const rows: TeamMessage[] = [];
  const pending = new Map(letters.map((letter) => [letter.executionId, letter]));
  const pendingTasks = new Map(tasks.map((task) => [task.sourceExecutionId, task]));
  function appendLetter(letter: TeamLetter) {
    rows.push({
      id: letter.executionId,
      at: letter.createdAt,
      text: '',
      role: 'member',
      letter,
    });
  }
  function appendTask(workTask: TeamWorkTask, at = workTask.createdAt) {
    rows.push({ id: workTask.taskId, at, text: '', role: 'member', workTask });
  }
  for (const message of history) {
    if (message.role === 'user' && isTeamHostInput(message.messageId)) {
      const receipt = pending.get(message.messageId);
      if (receipt) {
        appendLetter(receipt);
        pending.delete(message.messageId);
      }
      continue;
    }
    if (message.teamReceiptOnly) continue;
    if (message.role === 'user' && message.attachments?.length) {
      rows.push({
        id: message.messageId,
        at: message.createdAt,
        role: 'user',
        text: message.content,
        attachments: {
          sessionId: message.sessionId,
          messageId: message.messageId,
          items: message.attachments,
        },
      });
      continue;
    }
    // 同毫秒内的前言、回执和后续回复按运行中实际分块的顺序出现。
    const parts =
      message.role === 'assistant' && message.parts.length
        ? message.parts
        : [
            {
              kind: 'text',
              partId: message.messageId,
              text: message.content,
              startedAt: message.createdAt,
              tool: undefined,
            },
          ];
    for (const part of parts) {
      const tool = part.tool;
      if (tool?.name === 'Ask') {
        if (tool.errorCode === 'ask-onboarding-already-issued') continue;
        rows.push({
          id: tool.executionId,
          at: part.startedAt,
          role: 'member',
          text: '',
          ask: tool,
        });
        continue;
      }
      if (
        tool?.name === 'Automation' &&
        tool.status === 'succeeded' &&
        tool.result?.type === 'automation' &&
        tool.result.action === 'create' &&
        tool.result.automation
      ) {
        const { automationId, title } = tool.result.automation;
        rows.push({
          id: tool.executionId,
          at: part.startedAt,
          role: 'member',
          text: title,
          automationId,
        });
      }
      const executionId = part.tool?.executionId;
      if (executionId) {
        const letter = pending.get(executionId);
        if (letter) {
          appendLetter(letter);
          pending.delete(executionId);
        }
        const task = pendingTasks.get(executionId);
        if (task) {
          appendTask(task, part.startedAt);
          pendingTasks.delete(executionId);
        }
      }
      if (part.kind !== 'text') continue;
      const paragraphs = message.role === 'assistant' ? part.text.split(/\n\s*\n/) : [part.text];
      paragraphs.forEach((text, index) => {
        if (text.trim())
          rows.push({
            id: message.messageId + ':' + part.partId + ':' + index,
            at: part.startedAt,
            text,
            role: message.role === 'user' ? 'user' : 'member',
          });
      });
    }
  }
  for (const letter of pending.values()) appendLetter(letter);
  for (const task of pendingTasks.values()) appendTask(task);
  return rows.sort((a, b) => a.at - b.at);
}

export function TeamLetterRow({
  letter,
  characterId,
  members,
  onOpenMember,
}: {
  letter: TeamLetter;
  characterId: string;
  members: TeamPerson[];
  onOpenMember: (id: string) => void;
}) {
  const { t } = useTranslation('shell');
  const sent = letter.senderId === characterId;
  const peerId = sent ? letter.recipientId : letter.senderId;
  const member = members.find((person) => person.id === peerId);
  const peerName = member?.name ?? (sent ? letter.recipientName : letter.senderName);
  const labels = {
    note: sent ? 'chat.team.letterSent' : 'chat.team.letterFrom',
    consultation: sent ? 'chat.team.questionSent' : 'chat.team.questionFrom',
    reply: sent ? 'chat.team.answerSent' : 'chat.team.answerFrom',
    unanswered: sent ? 'chat.team.noAnswerTo' : 'chat.team.noAnswerFrom',
  } as const;
  return (
    <div className="team-letter-receipt">
      {t(labels[letter.kind ?? 'note'])}
      {member ? (
        <button type="button" className="team-member-mention" onClick={() => onOpenMember(peerId)}>
          <TeamAvatar people={[member]} assistant={member.id === BLANK_CHARACTER_ID} />
          {member.name}
        </button>
      ) : (
        <span>{peerName}</span>
      )}
    </div>
  );
}
