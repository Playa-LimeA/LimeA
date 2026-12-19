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

type Request = { seat: Role } & ({ project: Project } | { problem: string });

// 立项会扣款。只接受本轮完整的肯定指令，不能从反问、假设或转述中截出一句“批准”。
function givesApproval(body: string) {
  // 标题必须有书名号，不能把用户的“不”“吗”当成同名项目并吞掉。
  const words = body
    .replace(/《[^》]+》/g, '提案')
    .replace(projectNumber, '提案')
    .replace(/[，,。.!！\s]/g, '')
    .toLowerCase();
  if (
    /^(?:please)?(?:approve(?:this|the)?(?:proposal|it|提案)?|goahead(?:withthisproposal)?)$/.test(
      words,
    )
  )
    return true;
  const instruction = words
    .replace(/(?:这[个份版项]|该)?(?:提案|方案|项目|企划)|这[个份版项]/g, '它')
    .replace(/它+/g, '它')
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
  occupied: '负责人正在制作其他项目，等交付后再立项吧。',
};

export function approvalRequest(s: State, t: Turn): Request | undefined {
  const cmd = t.command;
  if (cmd.kind !== 'ask') return;
  const reference = proposalReference(cmd.text);
  if (!givesApproval(reference.body)) return;
  const seat = cmd.role === 'meeting' ? 'assistant' : cmd.role;
  const project = resolveProject(s, cmd.role, reference, 'approve');
  if (!project) return { seat, problem: '请引用要批准的提案卡，或告诉我编号，例如“批准 #3”。' };
  const actor = proposalSeat(t, cmd.role, project);
  if (!actor) return { seat, problem: '这份提案由其他成员负责，请找负责人或助理立项。' };
  if (project.status === 'rejected')
    return { seat: actor, problem: '《' + project.title + '》已驳回，无法立项。' };
  if (project.status !== 'idea')
    return { seat: actor, problem: '《' + project.title + '》已立项，不会重复扣款。' };
  const problem = approvalProblem(s, project);
  if (problem) return { seat: actor, problem: blocked[problem] };
  return { seat: actor, project };
}

export function approvalTarget(s: State, t: Turn, seat: Role) {
  if (s.closed || hasProposalAction(t)) return;
  const request = approvalRequest(s, t);
  if (request?.seat === seat && 'project' in request) return request.project;
}
