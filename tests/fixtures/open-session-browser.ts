import type { ElectronApplication, Page } from 'playwright';

/** 在临时登录分区中保留真实导航、拦截公网请求。 */
export async function stubBrowserSearch(app: ElectronApplication) {
  await app.evaluate(({ session }) => {
    session.fromPartition('persist:limea-browser-shared').protocol.handle('https', (request) => {
      const url = new URL(request.url);
      let title = '意外地址';
      if (url.href === 'https://www.bing.com/') title = 'Bing 首页';
      if (url.href === 'https://github.com/') title = '域名直达';
      if (
        url.origin === 'https://www.bing.com' &&
        url.pathname === '/search' &&
        url.searchParams.get('q') === '今天的 AI 新闻 & C++'
      )
        title = 'Bing 搜索结果';
      return new Response('<title>' + title + '</title>', {
        headers: { 'Content-Type': 'text/html; charset=utf-8' },
      });
    });
  });
}

export async function openSessionBrowser(page: Page) {
  const expand = page.getByRole('button', { name: '展开右侧栏', exact: true });
  const launch = page.locator('.details-launcher-entry').filter({ hasText: '浏览器' });
  const panel = page.locator('.workspace-root:visible .browser-panel');
  await expand.or(launch).or(panel).first().waitFor();
  if (await expand.isVisible()) await expand.click();
  if (!(await panel.isVisible())) await launch.click();
  await panel.waitFor();
  return panel;
}
