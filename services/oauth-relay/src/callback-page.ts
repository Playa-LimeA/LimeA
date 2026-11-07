import logo from './assets/limea-logo.png?inline';

const styles = `
:root {
  color-scheme: dark;
  font-family: system-ui, -apple-system, "Segoe UI", "Microsoft YaHei", sans-serif;
  color: oklch(0.94 0.004 270);
  background: oklch(0.205 0 0);
}
* { box-sizing: border-box; }
body {
  margin: 0;
  min-height: 100vh;
  min-height: 100svh;
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 32px 24px;
}
main {
  width: 100%;
  max-width: 28rem;
  text-align: center;
}
.logo {
  display: block;
  width: 128px;
  height: auto;
  margin: 0 auto 24px;
}
h1 {
  margin: 0 0 8px;
  font-size: 1rem;
  font-weight: 500;
  line-height: 1.6;
  text-wrap: balance;
}
p {
  margin: 0;
  color: oklch(0.75 0.006 270);
  font-size: 0.875rem;
  line-height: 1.8;
  overflow-wrap: anywhere;
  text-wrap: pretty;
}
.hint { margin-top: 8px; }
`;

export function callbackDocument(success: boolean, nonce: string) {
  const title = success ? '授权已提交，请回到 LimeA' : '授权未完成，请回到 LimeA';
  const detail = success
    ? '连接状态以 LimeA 中的显示为准。'
    : '请在应用中检查连接状态，或重新发起授权。';
  return `<!doctype html>
<html lang="zh-CN">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${success ? '授权已提交' : '授权未完成'} · LimeA</title>
  <style nonce="${nonce}">${styles}</style>
</head>
<body>
  <main aria-labelledby="title">
    <img class="logo" src="${logo}" alt="LimeA" width="128" height="43">
    <h1 id="title">${title}</h1>
    <p>${detail}</p>
    <p class="hint">你可以关闭此页面。</p>
  </main>
</body>
</html>`;
}
