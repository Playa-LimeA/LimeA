import { useEffect, useRef, type MouseEvent, type PointerEvent as ReactPointerEvent } from 'react';
import { dragPlan, type Frame } from '@/shared/games/ai-wars/match';
import { useGameAudio } from '../../../audio/audio-context';
import { useText } from './art';
import type { createDragEffects, Point } from './drag-effects';

type Effects = Awaited<ReturnType<typeof createDragEffects>>;

function onBoard(rect: DOMRect, x: number, y: number): Point {
  return { x: ((x - rect.left) * 1600) / rect.width, y: ((y - rect.top) * 900) / rect.height };
}

export function useCardDrag(
  frame: Frame,
  paused: boolean,
  play: (uid: string, target: string) => void,
) {
  const t = useText();
  const audio = useGameAudio();
  const layer = useRef<HTMLDivElement>(null);
  const fx = useRef<Effects | undefined>(undefined);
  const cancel = useRef<(() => void) | undefined>(undefined);
  const suppress = useRef(false);
  useEffect(() => {
    const host = layer.current!;
    let disposed = false;
    void import('./drag-effects')
      .then(({ createDragEffects }) => createDragEffects())
      .then((view) => {
        if (disposed) {
          view.destroy();
          return;
        }
        fx.current = view;
        host.appendChild(view.canvas);
      })
      .catch((err) => {
        if (!disposed) console.warn('AI Wars: drag renderer unavailable, click to play', err);
      });
    return () => {
      disposed = true;
      cancel.current?.();
      fx.current?.destroy();
      fx.current = undefined;
    };
  }, []);
  useEffect(() => {
    if (paused) fx.current?.clear();
    return () => cancel.current?.();
  }, [paused, frame]);

  function press(event: ReactPointerEvent<HTMLDivElement>) {
    if (!event.isPrimary || event.button !== 0 || cancel.current) return;
    suppress.current = false;
    if (paused || !frame.input || frame.event.stage !== 'main') return;
    const held = (event.target as Element).closest<HTMLButtonElement>('.aw-held');
    const uid = held?.dataset.uid;
    const card = frame.hand.find((c) => c.uid === uid);
    const host = layer.current;
    const view = fx.current;
    if (!held || !uid || !card || !host) return;
    const desk = host.closest<HTMLElement>('.aw-battle')!;
    const note = host.querySelector('span')!;
    const plan = dragPlan(frame, uid);
    const blocked = frame.event.items?.find((o) => o.card?.uid === uid)?.reason;
    const targets = Array.from(desk.querySelectorAll<HTMLElement>('[data-drop]')).filter((el) =>
      plan?.targets.includes(el.dataset.drop!),
    );
    const { pointerId, clientX, clientY } = event;
    const listeners = new AbortController();
    const opts = { signal: listeners.signal };
    let dragging = false;
    let selected: HTMLElement | undefined;
    let point: Point;

    const begin = () => {
      dragging = true;
      suppress.current = true;
      if (!view) return;
      const rest = held.querySelector<HTMLElement>('.aw-rest')!;
      const box = rest.getBoundingClientRect();
      const origin = onBoard(
        host.getBoundingClientRect(),
        box.left + box.width / 2,
        box.top + box.height / 2,
      );
      view.start(
        {
          ...origin,
          angle: (parseFloat(held.style.getPropertyValue('--tilt')) * Math.PI) / 180,
          scale: 1.02,
        },
        rest.querySelector('img'),
        card,
        !!plan?.aimed,
      );
      desk.dataset.dragging = uid;
      held.dataset.lifted = '';
      targets.forEach((el) => (el.dataset.droppable = ''));
      note.textContent =
        blocked ||
        (plan?.install
          ? t('拖至高亮运行槽', 'Drop on a highlighted slot')
          : card.kind === '攻击' && !plan?.targets.includes('hero')
            ? t('护主中 · 请选择设备', 'Guard active · Aim at a device')
            : plan?.aimed
              ? t('指向高亮目标', 'Aim at a highlighted target')
              : t('拖到中场打出', 'Drop in the centre'));
    };
    const move = (e: PointerEvent) => {
      if (e.pointerId !== pointerId) return;
      if (!dragging) {
        if (Math.hypot(e.clientX - clientX, e.clientY - clientY) < 7) return;
        begin();
      }
      if (!view) return;
      const rect = host.getBoundingClientRect();
      point = onBoard(rect, e.clientX, e.clientY);
      selected = undefined;
      let slot: Point | undefined;
      let nearest = Infinity;
      for (const el of targets) {
        const box = el.getBoundingClientRect();
        const dx = e.clientX - box.left - box.width / 2,
          dy = e.clientY - box.top - box.height / 2;
        const margin = el.classList.contains('aw-slot') ? rect.width * 0.009 : 0;
        const distance = Math.hypot(dx, dy);
        if (
          Math.abs(dx) > box.width / 2 + margin ||
          Math.abs(dy) > box.height / 2 + margin ||
          distance >= nearest
        )
          continue;
        nearest = distance;
        selected = el;
        if (plan?.install) slot = onBoard(rect, box.left + box.width / 2, box.top + box.height / 2);
      }
      for (const el of targets) el.toggleAttribute('data-aimed', el === selected);
      view.move(point, !!selected, slot);
    };
    const end = (commit: boolean) => {
      listeners.abort();
      cancel.current = undefined;
      if (held.hasPointerCapture(pointerId)) held.releasePointerCapture(pointerId);
      if (!commit) suppress.current = true;
      if (!dragging || !view) return;
      for (const el of targets) {
        delete el.dataset.droppable;
        delete el.dataset.aimed;
      }
      delete desk.dataset.dragging;
      const target = commit ? selected?.dataset.drop : undefined;
      if (target || !blocked) note.textContent = '';
      view.release(target ? point : undefined, () => {
        delete held.dataset.lifted;
        note.textContent = '';
      });
      if (commit) audio.play('deal');
      if (target) play(uid, target);
    };
    const abort = () => end(false);
    cancel.current = abort;
    held.setPointerCapture(pointerId);
    held.addEventListener('pointermove', move, opts);
    held.addEventListener(
      'pointerup',
      (e) => {
        if (e.pointerId !== pointerId) return;
        move(e);
        end(e.button === 0);
      },
      opts,
    );
    held.addEventListener('lostpointercapture', abort, opts);
    held.addEventListener('pointercancel', abort, opts);
    window.addEventListener('blur', abort, opts);
    window.addEventListener(
      'contextmenu',
      (e) => {
        e.preventDefault();
        abort();
      },
      opts,
    );
  }
  function guardClick(event: MouseEvent) {
    if (suppress.current && event.detail > 0) {
      event.stopPropagation();
      event.preventDefault();
    }
  }
  return { layer, press, guardClick, cancel };
}
