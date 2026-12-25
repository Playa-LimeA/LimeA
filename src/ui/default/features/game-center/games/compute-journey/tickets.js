const intro = 785,
  turn = 505,
  leave = 1960,
  finish = 2190;
const unit = (x) => Math.max(0, Math.min(1, x));
const smooth = (x) => ((x = unit(x)), x * x * (3 - 2 * x));
function between(a, b, f) {
  return a + (b - a) * f;
}
function pop(x) {
  return 1 + 2.2 * (x - 1) ** 3 + 1.2 * (x - 1) ** 2;
}

export function createTickets(host, skip, media, colors) {
  function art(i, face) {
    return '<img alt="" class="paper" src="' + media[(face ? '正' : '背') + (i + 1)] + '">';
  }

  host.innerHTML = `<div class="fan">${colors.map((c, i) => `<div class="ticket"><div class="back">${art(i, false)}</div><div class="front">${art(i, true)}</div></div>`).join('')}
   <div class="burst">${Array.from({ length: 16 }, (_, i) => (i % 4 === 1 ? `<img src="${media.twinkles}" alt="">` : `<i style="background:${colors[i % 6]}"></i>`)).join('')}</div>
   <div class="destination"></div>
 </div><span class="skipHint">轻点跳过</span>`;
  const fan = host.querySelector('.fan'),
    cards = [...host.querySelectorAll('.ticket')],
    flakes = [...host.querySelector('.burst').children];
  const label = host.querySelector('.destination');
  host.onclick = skip;
  function open(info) {
    label.textContent = info;
    host.hidden = false;
  }
  function paint(ms, pick, reduce) {
    if (host.hidden) return;
    const t = reduce ? 1360 : ms,
      w = host.clientWidth,
      h = host.clientHeight;
    const upright = w < 620 && h > w * 1.21,
      spread = upright ? 123 : 126;
    const rise = 1 - (1 - unit(t / 415)) ** 3,
      fanOut = smooth((t - 120) / 440);
    const select = unit((t - intro) / turn);
    const phase = smooth((t - leave) / (finish - leave));
    const focus = smooth(select * 1.35);
    const size = Math.max(
      0.22,
      Math.min(
        1.12,
        (w - 14) / (upright ? 472 : spread * 5 + 277),
        (h - 110) / (upright ? 464 : 399),
      ),
    );
    const win = Math.max(0.25, Math.min(1.46, (w - 38) / 251, (h - 112) / 337));
    const base = between(size, win, focus);
    host.style.opacity = String((reduce ? 1 : smooth(t / 150)) * (1 - phase));
    fan.style.transform = `translateY(${(1 - rise) * h * 0.43 + phase * phase * h * 0.21}px) scale(${base * (1 - 0.46 * phase)})`;
    for (let i = 0; i < cards.length; i++) {
      const el = cards[i],
        j = upright ? (i % 3) - 1 : i - 2.5,
        chosen = pick === i;
      const outward = fanOut * (1 - 0.23 * focus);
      const x = j * spread * outward,
        y = (upright ? (i < 3 ? -107 : 85) + j * j * 14 : j * j * 12 - 27) * outward;
      const jump = chosen ? Math.sin(Math.PI * select) : 0;
      const ratio = chosen ? 0 : focus;
      const center = chosen ? smooth(select * 1.36) : 0;
      const tilt = between(j * 12 * outward, -4.5, center) + jump * 6;
      const flip = chosen ? 180 * pop(unit((select - 0.28) / 0.72)) : 0;
      const dx = (x * (1 - center) * size) / base;
      const dy = between((y * size) / base, -9, center) - jump * 49 + ratio * 72;
      const scale =
        (0.48 + 0.52 * rise) * (chosen ? 1 + 0.06 * jump : ((1 - ratio * 0.32) * size) / base);
      el.style.zIndex = String(chosen && select > 0.15 ? 9 : i + 1);
      el.style.opacity = String(1 - smooth(ratio));
      el.style.transform = `translate(${dx}px,${dy}px) rotate(${tilt}deg) scale(${scale}) rotateY(${flip}deg)`;
    }
    const show = smooth((t - 1150) / 155);
    label.style.opacity = String(show);
    label.style.transform = `translateX(-50%) translateY(${(1 - show) * 14}px)`;
    const thrown = unit((t - 1090) / 880);
    for (let i = 0; i < flakes.length; i++) {
      const a = (i * 2 * Math.PI) / flakes.length + 0.1,
        r = reduce ? 1 : 1 - (1 - thrown) ** 3;
      const chip = flakes[i],
        star = chip.tagName === 'IMG';
      const x = Math.cos(a) * (108 + r * (45 + (i % 3) * 20));
      const y = Math.sin(a) * (123 + r * (26 + (i % 4) * 12)) + (reduce ? 0 : thrown ** 2 * 80) - 9;
      chip.style.opacity = String(smooth(thrown * 9) * (star ? 1 : 1 - smooth((thrown - 0.5) * 2)));
      chip.style.transform = `translate(-50%,-50%) translate(${x}px,${y}px) rotate(${star ? i * 30 : 85 * i + thrown * 250}deg) scale(${0.5 + r * 0.5})`;
    }
  }
  function hide() {
    host.hidden = true;
  }
  return { open, paint, hide, finish, leave, flip: intro + turn * 0.28, reveal: 1090 };
}
