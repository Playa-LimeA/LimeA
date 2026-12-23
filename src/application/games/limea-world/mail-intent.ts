import type { StaffRole } from '../../../shared/games/limea-world/chat-invite.ts';
import type { Handoff } from '../../../shared/games/limea-world/handoff.ts';
import { staff, type World } from '../../../shared/games/limea-world/world.ts';
import { proposalReference } from './proposal-target.ts';

export type Contact = { kind: Handoff['kind'] | 'directory'; target?: StaffRole };
const aliases = {
  assistant: /^(?:助理|助手|assistant\b)/i,
  product: /^(?:产品策划|产品主管|产品经理|策划|product\b)/i,
  studio: /^(?:制作主管|制作人|producer\b|studio\b)/i,
  growth: /^(?:内容运营|运营主管|运营|creator\b|growth\b)/i,
};

// 只接受本轮明确的交办短句。只看动词后紧接的人名或岗位，后文提到的人不能成为收件人。
function recipient(w: World, phrase: string) {
  const action = phrase
    .replace(
      /^(?:(?:请(?=你|帮我|替我|问|联系|发|找|让|给|跟|转|叫|安排|私信)|帮我|麻烦|拜托|替我|你|去|直接|再|先|可以|能不能|能否)\s*)+/u,
      '',
    )
    .replace(/^(?:please\s+)?(?:can you\s+)?/i, '');
  if (
    /^(?:给|跟|和)/.test(action) &&
    !/沟通|转达|询问|确认|联系|发(?:个|条)?(?:消息|私信)|聊|商量|问|说/.test(action)
  )
    return;
  if (
    /^(?:请问|问(?:一下|下)?)?.+(?:的职责|是什么关系|的工作是什么)|(?:写|做|拟|准备|提交|整理)(?:过|好)?的(?:提案|企划|方案)|(?:过|了)(?:没|吗|没有)|(?:已经|是否)(?:联系|问过|发过)|\bdid you\b/i.test(
      action,
    )
  )
    return;
  const tail = action.match(
    /^(?:私信给?|发(?:个|条)?(?:私信|消息)给|联系|问问|问|转告|转交给?|交给|找|让|请|叫|给|跟|和|安排|派|(?:delegate(?: to)?|contact|message|ask|find)\b)\s*(?:下|一下|一位|一个|个|the\b)?\s*(.+)/i,
  )?.[1];
  if (!tail) return;
  const named = staff.filter((r) => {
    const name = w.people.find((p) => p.role === r)?.name;
    return name && tail.toLowerCase().startsWith(name.toLowerCase());
  });
  const role = staff.find((r) => aliases[r].test(tail));
  if (role) return role;
  if (named.length) return named.length === 1 ? named[0] : undefined;
  if (
    /^(?:(?:合适|适合|靠谱|专业|有空|空闲|能干)的?)?(?:人(?!才网|事)|同事|主管|someone\b|somebody\b)/i.test(
      tail,
    )
  )
    return 'any';
}

export function mailIntent(w: World, sender: StaffRole, raw: string): Contact | undefined {
  const text = proposalReference(raw)
    .body.replace(/「[^」]*」|“[^”]*”|《[^》]*》|"[^"]*"|\x60[^\x60]*\x60/g, ' ')
    .trim();
  if (
    !text ||
    /(?:不要|不用|别|不必|不需要|不许|先不|暂不|不想|禁止)(?!超过|高于|低于|大于|小于|多于|少于|超出)|如果|假如|举例|比如|例如|转述|怎么才能|要不要|\b(?:don't|not|never|if)\b/i.test(
      text,
    )
  )
    return;
  // 允许「上次聊的毕业照批修工具，找个合适的人写提案」。背景中的动作不授予起草权限。
  const clauses = text.split(/[。！？；，,;!?\n]/);
  for (const [index, phrase] of clauses.entries()) {
    if (/上次|之前|昨天|已经|\bpreviously\b/i.test(phrase)) continue;
    const target = recipient(w, phrase.trim());
    if (!target || target === sender) continue;
    const proposal =
      /(?:写|做|出|来|起草|拟|准备|提交|生成|整理|给我).{0,18}(?:提案|企划|方案)|(?:提案|企划|方案).{0,15}(?:起草|撰写|提交)|\b(?:draft|write|make)\b.*\bproposal\b/i.test(
        clauses.slice(index).join('，'),
      );
    return { kind: proposal ? 'proposal' : 'consult', ...(target === 'any' ? {} : { target }) };
  }
  if (/通讯录|同事名单|部门人手|谁有空|谁在忙|档期|工作量|排期|\b(?:workload|roster)\b/i.test(text))
    return { kind: 'directory' };
}
