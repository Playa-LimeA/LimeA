import {
  approvalProblem,
  type Project,
  type Role,
} from '../../../shared/games/limea-world/world.ts';
import type { State, Turn } from './rules.ts';
import {
  hasProposalAction,
  projectNumber,
  proposalReference,
  proposalSeat,
  resolveProject,
} from './proposal-target.ts';

export type DecisionKind = 'approve' | 'reject';
type Request = { kind: DecisionKind; seat: Role } & ({ project: Project } | { problem: string });

// 只接受老板本轮的整句指令。否定、提问、暂缓或转述中出现的动作词不能触发审批。
function decisionKind(body: string): DecisionKind | undefined {
  // 标题必须有书名号，不能把用户的“不”“吗”当成同名项目并吞掉。
  const words = body
    .replace(/《[^》]+》/g, '提案')
    .replace(projectNumber, '提案')
    .replace(/\s/g, '')
    .toLowerCase();
  const compact = words.replace(/[，,。.!！]/g, '');
  if (/^(?:please)?reject(?:this|the)?(?:proposal|it|提案)?$/.test(compact)) return 'reject';
  if (
    /^(?:please)?(?:approve(?:this|the)?(?:proposal|it|提案)?|goahead(?:withthisproposal)?)$/.test(
      compact,
    )
  )
    return 'approve';
  const instruction = words
    .replace(/(?:这[个份版项]|该)?(?:提案|方案|项目|企划)|这[个份版项]/g, '它')
    .replace(/它+/g, '它');
  if (rejectsProposal(instruction)) return 'reject';
  if (givesApproval(instruction.replace(/[，,。.!！]/g, ''))) return 'approve';
}

function rejectsProposal(text: string) {
  const instruction = text
    .replace(/^(?:它)?(?:不行|不合适|不太合适|不靠谱|不划算)(?:[，,。.!！]+|(?=咱们|我们))/, '')
    .replace(/[，,。.!！]/g, '')
    .replace(/吧$/, '');
  // 只说“这个方案不行”仍可继续讨论，不作为终止决定。
  const reject =
    /^(?:请你?|麻烦你|帮我|我)?(?:直接|正式)?(?:把它|它)?(?:驳回|否决|拒绝)(?:它|掉)?$/;
  const abandon = /^(?:它)?(?:咱们|我们|我)?(?:决定|就)?(?:不做它?了|不立项了|不再做它了)$/;
  return reject.test(instruction) || abandon.test(instruction);
}

function givesApproval(text: string) {
  const instruction = text
    .replace(/^(?:它)?(?:可以|不错|没问题|好的?|行|没意见)/, '')
    .replace(/^(?:麻烦你|请你?|帮我|我|那)?(?:就|直接|正式)?/, '')
    .replace(/吧$/, '');
  const approve =
    /^(?:批准它?(?:并扣款|立项|开工)?|它(?:我?批准了?|通过)|审批通过|同意(?:它|立项|开工))$/;
  const proceed = /^(?:按它|这样|这么)(?:来|办|做|执行|开始做|开工|推进|定了)$/;
  const launch = /^(?:它?(?:立项|开工|开始做|开始制作|立项开工)|把它立项)$/;
  return approve.test(instruction) || proceed.test(instruction) || launch.test(instruction);
}

const blocked = {
  noMoney: '公司现金不足，无法支付这份提案的预算。',
  late: '这个月剩下的时间不够完成项目，暂时无法立项。',
  occupied: '暂无可派人手，请到「招聘与排期」查看档期与精力。',
};

export function decisionRequest(s: State, t: Turn): Request | undefined {
  const cmd = t.command;
  if (cmd.kind !== 'ask') return;
  const reference = proposalReference(cmd.text);
  const kind = decisionKind(reference.body);
  if (!kind) return;
  const rejecting = kind === 'reject';
  const seat = cmd.role === 'meeting' ? 'assistant' : cmd.role;
  const project = resolveProject(s, cmd.role, reference, kind);
  if (!project)
    return {
      kind,
      seat,
      problem: rejecting
        ? '请引用要驳回的提案卡，或告诉我编号，例如“驳回 #3”。'
        : '请引用要批准的提案卡，或告诉我编号，例如“批准 #3”。',
    };
  const actor = proposalSeat(t, cmd.role, project);
  if (!actor) return { kind, seat, problem: '这份提案由其他成员负责，请找负责人或助理处理。' };
  if (project.status === 'rejected')
    return {
      kind,
      seat: actor,
      problem: '《' + project.title + '》已驳回，' + (rejecting ? '不会重复处理。' : '无法立项。'),
    };
  if (project.status !== 'idea')
    return {
      kind,
      seat: actor,
      problem: '《' + project.title + '》已立项，' + (rejecting ? '不能驳回。' : '不会重复扣款。'),
    };
  if (kind === 'approve') {
    const problem = approvalProblem(s, project);
    if (problem)
      return {
        kind,
        seat: actor,
        problem:
          problem === 'occupied' && !s.staffing
            ? '负责人正在制作其他项目，等交付后再立项吧。'
            : blocked[problem],
      };
  }
  return { kind, seat: actor, project };
}

export function decisionTarget(s: State, t: Turn, seat: Role) {
  if (s.closed || hasProposalAction(t)) return;
  const request = decisionRequest(s, t);
  if (request?.seat === seat && 'project' in request) return request;
}
