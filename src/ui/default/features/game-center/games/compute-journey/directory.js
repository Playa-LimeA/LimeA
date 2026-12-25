export function directory(select, busy, route, media, $) {
  const headquarters = route.filter((t) => t.company);

  const mark = (c) => '<img alt="" src="' + media[c.key + '-mark'] + '">';
  const face = (c) =>
    '<span class="face">' +
    (c.avatar ? '<img alt="" src="' + media[c.avatar] + '">' : mark(c)) +
    '</span>';
  const model = (c) =>
    c.avatar
      ? c.avatar === 'Muse'
        ? 'Muse 娘 · Llama'
        : c.avatar === 'Doubao'
          ? '豆包娘 · Doubao'
          : c.avatar === 'Qwen'
            ? '千问娘 · Qwen'
            : c.avatar + ' 娘'
      : '算力厂商 · ' + c.model;
  const short = (c) =>
    c.avatar === 'Doubao'
      ? '豆包'
      : c.avatar === 'Muse'
        ? 'Muse · Llama'
        : c.avatar === 'Qwen'
          ? 'Qwen · 千问'
          : c.avatar;
  const page = $('directory');
  function show() {
    if (page.open || busy()) return;
    page.showModal();
    page.scrollTop = 0;
  }
  function visit(t) {
    page.close();
    select(t);
  }
  function shift(t, d) {
    select(headquarters[(headquarters.indexOf(t) + d + headquarters.length) % headquarters.length]);
  }
  $('companies').onclick = show;
  page.querySelector('.x').onclick = () => page.close();
  page.onclick = (e) => {
    const b = page.getBoundingClientRect();
    if (e.clientX < b.left || e.clientX > b.right || e.clientY < b.top || e.clientY > b.bottom)
      page.close();
  };
  for (const t of headquarters) {
    const c = t.company,
      item = globalThis.document.createElement('button');
    item.className = 'entry';
    item.style.setProperty('--tone', c.color);
    item.dataset.key = c.key;
    item.setAttribute(
      'aria-label',
      c.name + ' · ' + (c.avatar ? short(c) : c.service) + ' · 第 ' + c.number + ' 格',
    );
    item.innerHTML =
      face(c) +
      '<span class="names"><b>' +
      c.name +
      '</b><small>' +
      (c.avatar ? short(c) : c.service) +
      '</small></span><em>' +
      String(c.number).padStart(2, '0') +
      '</em>';
    item.onclick = () => visit(t);
    $(c.avatar ? 'models' : 'vendors').append(item);
  }
  function render(t, head) {
    const c = t.company;
    const preview = c.avatar ? '主场抽三选一 · 其他角色抽一张' : '硬件厂商 · 提供算力设备';
    const main = $('details');
    main.style.setProperty('--tone', c.color);
    main.innerHTML =
      head +
      '<div class="identity' +
      (c.avatar ? '' : ' hardware') +
      '">' +
      face(c) +
      '<div><h2>' +
      c.name +
      '</h2><small>' +
      model(c) +
      '</small></div></div>' +
      '<p class="service"><b>' +
      c.service +
      '</b>　' +
      c.description +
      '</p>' +
      '<div class="owners">' +
      preview +
      '</div>' +
      '<div class="trip"><button id="prevCo" title="上一家（左方向键）">‹ 上一家</button>' +
      '<button id="showAll" title="查看公司名录">全部公司</button>' +
      '<button id="nextCo" title="下一家（右方向键）">下一家 ›</button></div>';
    $('prevCo').onclick = () => shift(t, -1);
    $('nextCo').onclick = () => shift(t, 1);
    $('showAll').onclick = show;
    $('detail').scrollTop = 0;
  }
  return { show, shift, render };
}
