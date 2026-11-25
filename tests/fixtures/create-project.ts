import type { Page } from 'playwright';

/** Adds the directory supplied by the test's native picker stub through the actual project form. */
export async function createProjectFromOpenMenu(page: Page) {
  await page.getByRole('menuitem', { name: '创建项目', exact: true }).click();
  const editor = page.getByRole('dialog', { name: '创建本地项目', exact: true });
  await editor.getByRole('button', { name: '添加文件夹', exact: true }).click();
  await editor.getByRole('button', { name: '创建项目', exact: true }).click();
  const restore = editor.getByRole('button', { name: '使用已有项目', exact: true });
  const needsRestore = await Promise.race([
    editor.waitFor({ state: 'hidden' }).then(() => false),
    restore.waitFor().then(() => true),
  ]);
  if (needsRestore) await restore.click();
  await editor.waitFor({ state: 'hidden' });
}
