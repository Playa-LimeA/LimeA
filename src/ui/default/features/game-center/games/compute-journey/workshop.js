import { companies, sign } from './card-ledger.js';
import { constructionCue } from './assembly.js';
import { assemblySound } from './journey-cues.ts';
import { bindSlot } from './slot-drag.js';

const titles = ['', '计算机房', '数据中心', '智算大厦'];
const unit = (n) => Math.min(1, Math.max(0, n));
const ease = (x) => x * x * (3 - 2 * x);

function gpu(card, img, old = false) {
  const blades = Array.from(
    { length: 9 },
    (_, i) => '<i style="rotate:' + i * 40 + 'deg"></i>',
  ).join('');
  const fan = '<span class="ws-fan"><span>' + blades + '</span></span>';
  return `<div class="ws-gpu ${old ? 'ws-old' : 'ws-new'}" data-vendor="${card.company}">
    <div class="ws-pins"></div>
    <div class="ws-shell">
      ${fan}<span class="ws-brand">${img(card.company + '-mark')}<b>${companies.get(card.company).name}</b></span>${fan}
    </div>
  </div>`;
}

function rig(plan, img) {
  const { previous, card, slot } = plan;
  return `<div class="ws-bench">
    <div class="ws-machine">
      <div class="ws-pcb">
        <div class="ws-socket"></div>
        <div class="ws-lamps"><b>插槽 0${slot + 1}</b><span></span><i></i><i></i><i></i></div>
      </div>
      <div class="ws-guides" aria-hidden="true"><i></i><i></i><i></i></div>
      ${previous ? gpu(previous, img, true) : ''}${gpu(card, img)}
      <div class="ws-lock"><i></i><i></i></div>
      <div class="ws-live">${img('card-thunder')}已通电</div>
      ${img('stars', 'ws-spark')}
    </div>
  </div>`;
}

function output({ before, total }) {
  return `常驻算力 <b>${before} → ${total}</b> <em>${sign(total - before)} T</em>`;
}

function view(plan, img, manual) {
  const { card, previous, slot, name, level, id } = plan;
  const detail = card
    ? previous
      ? '替换「' + previous.title + '」'
      : '装入插槽 0' + (slot + 1)
    : '第 ' +
      (id + 1) +
      ' 格 · ' +
      (level === 1 ? '新建节点' : level - 1 + ' 级 → ' + level + ' 级');
  const title = card ? card.title : titles[level];
  return `<header class="ct-banner">
      ${img(name)}<div><small>${name} · ${detail}</small><h2 id="ct-title">${title}</h2></div>
      ${img(card ? 'card-gpu-' + card.company : 'card-tools')}
    </header>
    ${card ? rig(plan, img) : '<div class="ws-site">' + img('stars', 'ws-spark') + '</div>'}
    <div class="ws-ticket">
      <div class="ws-progress">${'<span></span>'.repeat(plan.kind === 'build' ? 6 : 4)}</div>
      <strong role="status"></strong>
      <div class="ws-output">${manual ? `预计变化 <em>${sign(card.output - (previous?.output ?? 0))} T</em>` : output(plan)}</div>
    </div>
    <div class="ws-tools">
      ${manual ? '<button type="button" class="ct-button ws-back">返回报价 · Esc</button><button type="button" class="ct-button ct-primary ws-auto" disabled>一键插入</button>' : ''}
      <button type="button" class="ws-skip">跳过动画 · Esc</button>
    </div>`;
}

// Drive the physical card and latch from the same board clock as the map.
// A replacement leaves the socket before the new edge connector can enter.
function insert(rig, t, replacing, manual, dragged) {
  const swap = replacing && !manual ? 0.24 : 0;
  const progress = unit((t - swap) / (1 - swap));
  const align = manual ? 1 : ease(unit(progress / 0.29));
  const start = manual ? 0 : 0.31;
  const end = manual ? (dragged ? 0.14 : 0.23) : 0.6;
  const initial = dragged ? 17 / 22 : 0;
  const drop = initial + (1 - initial) * ease(unit((progress - start) / (end - start)));
  const lock = ease(unit((progress - end) / 0.1));
  const power = unit((progress - end - 0.1) / (0.9 - end));
  const style = rig.style;
  if (swap) {
    const out = ease(unit(t / swap));
    style.setProperty('--eject', out);
  }
  style.setProperty('--align', align);
  style.setProperty('--drop', drop);
  style.setProperty('--lock', lock);
  style.setProperty('--voltage', power);
  style.setProperty('--turn', power * power * (manual ? 850 : 520) + 'deg');
  return t < swap ? 0 : progress < start ? 1 : progress < end ? 2 : lock < 1 ? 3 : 4;
}

export function createWorkshop({ dialog, open, img, sound, signal, buildSite }) {
  const calm = globalThis.matchMedia('(prefers-reduced-motion: reduce)');
  let active;
  function clear() {
    const job = active;
    active = null;
    job?.unbind?.();
    job?.site?.finish();
    if (job) dialog.close();
    return job;
  }
  signal.addEventListener('abort', clear, { once: true });

  function skip() {
    const job = clear();
    if (!job) return false;
    if (!signal.aborted) {
      if (job.waiting) job.resume(false);
      else job.resume();
    }
    return true;
  }

  function paint(job, t) {
    const { plan, site, bench, status, bars } = job;
    const frame = site
      ? constructionCue(plan.kind, t)
      : insert(bench, t, !!plan.previous, job.manual, job.dragged);
    site?.frame(frame);
    const cue = assemblySound(frame, job.cpu, job.speed);
    if (cue && cue !== job.lastSound) sound(cue);
    job.lastSound = cue;
    const phase = site ? frame.phase : frame;
    if (job.phase === phase) return;
    job.phase = phase;
    const steps = plan.card
      ? ['退出旧卡', '对准插槽', '插入算力卡', '锁紧卡扣', '装机完成']
      : [
          plan.level === 1 ? '铺设基座' : '扩建楼层',
          '安装机柜',
          '铺设顶板',
          '连接散热系统',
          plan.level === 1 ? '建造完成' : '升级完成',
        ];
    status.textContent =
      phase === 'stamp' ? '盖下头像章' : phase === 'ink' ? '铺开专属色' : steps[phase];
    dialog.dataset.phase = String(phase);
    const filled = phase === 'stamp' ? 0 : phase === 'ink' ? 1 : bars.length - 4 + phase;
    bars.forEach((b, i) => b.classList.toggle('lit', i < filled));
  }

  function show(plan, cpu, manual, resume) {
    const kind = plan.card ? 'ws-install' : 'ws-build';
    dialog.dataset.phase = '0';
    open(
      view(plan, img, manual),
      'ws-show ' + kind + (cpu ? ' ws-cpu' : manual ? ' ws-manual ws-waiting' : ''),
    );
    active = {
      plan,
      cpu,
      manual,
      resume,
      age: 0,
      status: dialog.querySelector('.ws-ticket strong'),
      bars: dialog.querySelectorAll('.ws-progress span'),
      bench: dialog.querySelector('.ws-machine'),
      site: plan.card ? null : buildSite(plan, !cpu),
    };
    dialog.querySelector('.ws-skip').onclick = skip;
    return active;
  }

  function ready(job) {
    const { bench, status } = job;
    const accept = (dragged) => {
      if (active !== job || !job.waiting || signal.aborted) return;
      job.waiting = false;
      job.unbind();
      job.unbind = null;
      job.dragged = dragged;
      // The table commits and saves synchronously. play() takes over this
      // same bench with the authoritative result, without a second deal.
      job.resume(true);
    };
    bench.style.setProperty('--eject', 1);
    bench.style.setProperty('--align', 1);
    job.bars[0].classList.add('lit');
    job.unbind = bindSlot(bench, status, () => accept(true), sound);
    const auto = dialog.querySelector('.ws-auto');
    auto.disabled = false;
    auto.onclick = () => accept(false);
    auto.onkeydown = (e) => {
      if (e.repeat) e.preventDefault();
    };
    auto.focus({ preventScroll: true });
    dialog.dataset.phase = '1';
  }

  function prepare(plan, decide) {
    try {
      const job = show(plan, false, true, decide);
      job.waiting = true;
      dialog.querySelector('.ws-back').onclick = skip;
      if (plan.previous && !calm.matches) {
        job.status.textContent = '退出旧卡';
        sound('slide');
      } else ready(job);
    } catch (error) {
      clear();
      console.warn('无法打开手动装机台', error);
      decide(false);
    }
  }

  function play(plan, cpu, speed, resume) {
    try {
      const job = active ?? show(plan, cpu, false, resume);
      job.plan = plan;
      job.resume = resume;
      job.speed = speed;
      job.age = 0;
      const fresh = plan.kind === 'build';
      if (cpu) job.duration = (fresh ? 1520 : plan.card ? 1350 : 1050) / speed;
      else job.duration = fresh ? 4020 : job.manual ? 1750 : 2530;
      if (job.manual) {
        dialog.classList.remove('ws-waiting');
        dialog.querySelector('.ws-output').innerHTML = output(plan);
        dialog.focus({ preventScroll: true });
      }
      paint(job, calm.matches ? 1 : 0);
      return true;
    } catch (error) {
      clear();
      console.warn('无法播放装配动画', error);
      return false;
    }
  }

  function tick(dt) {
    const job = active;
    if (!job) return false;
    try {
      if (job.waiting) {
        if (!job.unbind) {
          job.age += Math.min(100, dt);
          const out = calm.matches ? 1 : unit(job.age / 510);
          job.bench.style.setProperty('--eject', ease(out));
          if (out === 1) ready(job);
        }
        return true;
      }
      job.age += Math.min(100, dt);
      if (calm.matches && job.manual) {
        paint(job, 1);
        if (job.age < 850) return true;
      } else if (!calm.matches && job.age < job.duration) {
        paint(job, job.age / job.duration);
        return true;
      }
    } catch (error) {
      console.warn('装配动画提前结束', error);
    }
    skip();
    return true;
  }

  return {
    enabled: (cpu, speed) => active?.manual || (!calm.matches && !(cpu && speed === 12)),
    prepare,
    play,
    tick,
    skip,
  };
}
