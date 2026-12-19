export const chatZh = {
  chatRooms: '会话',
  chatMembers: '{{n}} 位成员',
  chatPrivate: '私聊',
  chatPreview: '{{name}} · {{text}}',
  chatMessageTo: '发消息给{{name}}',
  chatDiscuss: '输入会议议题',
  chatInvite: '发起讨论，成员会依次回复。',
  chatEmpty: '还没有消息',
  chatPending: '{{name}}正在回复…',
  chatInterrupted: '{{name}}的回复中断了',
  chatDraft: '草稿',
  chatLocal: '本地模拟会根据当前经营情况提供建议。',
};

export const chatEn: Record<keyof typeof chatZh, string> = {
  chatRooms: 'Conversations',
  chatMembers: '{{n}} members',
  chatPrivate: 'Direct message',
  chatPreview: '{{name}} · {{text}}',
  chatMessageTo: 'Message {{name}}',
  chatDiscuss: 'Enter a topic for the team',
  chatInvite: 'Start a discussion. Team members will reply in turn.',
  chatEmpty: 'No messages yet',
  chatPending: '{{name}} is replying…',
  chatInterrupted: 'Reply from {{name}} interrupted',
  chatDraft: 'Draft',
  chatLocal: 'Local simulation uses your company’s current figures to offer advice.',
};
