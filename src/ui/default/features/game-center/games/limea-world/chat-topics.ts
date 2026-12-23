import { monthEnd } from '../../../../../../shared/games/limea-world/calendar';
import {
  approvalProblem,
  monthlyPayroll,
  projectSchedule,
  type ChatRoom,
  type WorldView,
} from '../../../../../../shared/games/limea-world/world';
import { money, type useWords } from './panels';

type Topic = { kind: 'idea' | 'project' | 'market' | 'money'; label: string; text: string };

function topic(kind: Topic['kind'], label: string, text: string): Topic {
  return { kind, label, text };
}

function shortTitle(title: string) {
  const chars = Array.from(title);
  return chars.length > 9 ? chars.slice(0, 8).join('') + '…' : title;
}

export function chatTopics(w: WorldView, room: ChatRoom, t: ReturnType<typeof useWords>): Topic[] {
  if (w.closed) return [];
  const dates = { day: w.day, end: monthEnd(w.day) };
  const cash = () =>
    topic(
      'money',
      t(room === 'meeting' ? 'topicCash' : 'topicCashShort'),
      t('topicCashDraft', {
        cash: money(w.cash),
        overhead: money(monthlyPayroll(w)),
      }),
    );
  const need = () => topic('idea', t('topicNeed'), t('topicNeedDraft'));
  const channel = () =>
    topic(
      'market',
      t('topicChannel'),
      t('topicChannelDraft', { ...w.heat, forumName: t('forum'), videoName: t('video') }),
    );
  if (room === 'assistant') {
    return [cash(), topic('project', t('topicPriority'), t('topicPriorityDraft', dates))];
  }
  if (room === 'growth') {
    return [topic('idea', t('topicSponsor'), t('topicSponsorDraft')), channel()];
  }
  const ideas = w.projects.filter((p) => p.status === 'idea');
  if (room === 'product') {
    const product =
      ideas.find((p) => p.kind === 'product') ??
      w.projects.find((p) => p.status === 'active' && p.kind === 'product');
    if (!product) return [need(), topic('money', t('topicPrice'), t('topicPriceDraft'))];
    const price = { title: product.title, cost: money(product.cost), price: money(product.price) };
    return [
      topic('idea', t('topicBuyer'), t('topicBuyerDraft', price)),
      topic('money', t('topicBreakEven'), t('topicBreakEvenDraft', price)),
    ];
  }
  const active = w.projects.filter((p) => p.status === 'active').sort((a, b) => a.due - b.due);
  const next = active[0];
  const launch = next && t('topicLaunchDraft', { title: next.title, day: next.due });
  if (room === 'studio') {
    return [
      launch
        ? topic('project', t('topicRisk'), launch)
        : topic('idea', t('topicNiche'), t('topicNicheDraft')),
      topic('project', t('topicSchedule'), t('topicScheduleDraft', dates)),
    ];
  }

  const topics: Topic[] = [];
  const idea = ideas.find((p) => !approvalProblem(w, p));
  if (idea) {
    const cost = money(idea.cost);
    topics.push(
      topic(
        'idea',
        t('topicInvest', { title: shortTitle(idea.title), cost }),
        t('topicInvestDraft', {
          title: idea.title,
          cost,
          days: projectSchedule(w, idea).days,
        }),
      ),
    );
  }
  if (next && launch) {
    const label = t(next.due === w.day + 1 ? 'topicTomorrow' : 'topicLaunch', {
      title: shortTitle(next.title),
      day: next.due,
    });
    topics.push(topic('project', label, launch));
  }
  if (!topics.length) topics.push(need());
  if (topics.length < 2) topics.push(cash());
  topics.push(w.posts.length ? topic('market', t('topicNews'), t('topicNewsDraft')) : channel());
  return topics;
}
