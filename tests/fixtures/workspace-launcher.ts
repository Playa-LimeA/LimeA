import type { Page } from 'playwright';

/** 新建 Work 窗口没有打开的标签，工具入口在默认收起的右栏内。 */
export async function openWorkspaceLauncher(page: Page) {
  const work = page.locator('.workspace-root[data-conversation-mode="work"]:visible');
  const toggle = work.locator('.cy-sidebar-toggle[data-side="right"]');
  await toggle.waitFor();
  if ((await toggle.getAttribute('aria-expanded')) === 'false') await toggle.click();
  const launcher = work.getByRole('navigation', { name: '工作区入口', exact: true });
  await launcher.waitFor();
  return launcher;
}
