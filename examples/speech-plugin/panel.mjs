export function mount(container, context) {
  const zh = context.language.startsWith('zh');
  const style = document.createElement('style');
  style.textContent =
    'p{margin:0 0 12px}label{display:flex;align-items:center;justify-content:space-between;gap:16px;margin:12px 0}input,button{padding:8px;border:1px solid var(--border);border-radius:6px;background:var(--card);color:var(--foreground)}input{width:120px}';
  container.append(style);
  const note = document.createElement('p');
  note.textContent = zh
    ? '此示例只生成本机提示音，不调用语音服务。'
    : 'This example generates a local tone without contacting a speech service.';
  container.append(note);
  for (const [key, label, min, max, step] of [
    ['frequency', zh ? '频率' : 'Frequency', 100, 2000, 10],
    ['duration', zh ? '时长' : 'Duration', 0.1, 2, 0.1],
  ]) {
    const row = document.createElement('label');
    row.textContent = label;
    const input = document.createElement('input');
    input.type = 'number';
    input.min = String(min);
    input.max = String(max);
    input.step = String(step);
    input.value = String(context.configuration.options[key]);
    input.addEventListener('input', () => context.updateOptions({ [key]: Number(input.value) }), {
      signal: context.signal,
    });
    row.append(input);
    container.append(row);
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.textContent = zh ? '扫描本机模型' : 'Scan local models';
  const result = document.createElement('p');
  result.setAttribute('role', 'status');
  button.addEventListener(
    'click',
    async () => {
      button.disabled = true;
      try {
        const models = await context.action('scanModels', null);
        if (!context.signal.aborted) result.textContent = models.map((v) => v.label).join(', ');
      } catch {
        if (!context.signal.aborted)
          result.textContent = zh
            ? '先保存当前配置，再扫描模型。'
            : 'Save your configuration before scanning models.';
      } finally {
        if (!context.signal.aborted) button.disabled = false;
      }
    },
    { signal: context.signal },
  );
  container.append(button, result);
  return () => container.replaceChildren();
}
