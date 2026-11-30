import type { Locator, Page } from 'playwright';

/**
 * 通过真实轮播翻页按钮（上一个角色 / 下一个角色）切换到目标角色卡，
 * 并等待该卡片可见且进入选中态（aria-pressed="true"）。
 */
export async function selectCarouselCharacter(scope: Locator | Page, name: string) {
  const carousel = scope.locator('.character-carousel');
  await carousel.waitFor();
  const cards = carousel.locator('.character-tile');
  await cards.filter({ hasText: name }).first().waitFor({ state: 'attached' });
  const { total, targetIndex, currentIndex } = await cards.evaluateAll((elements, expected) => {
    const names = elements.map(
      (element) => element.querySelector('.character-tile-name')?.textContent?.trim() ?? '',
    );
    const exact = names.indexOf(expected);
    const targetIndex = exact >= 0 ? exact : names.findIndex((text) => text.includes(expected));
    const currentIndex = elements.findIndex((element) => element.getAttribute('tabindex') === '0');
    return { total: elements.length, targetIndex, currentIndex };
  }, name);
  if (targetIndex < 0) {
    throw new Error(`未在角色轮播中找到角色卡：${name}`);
  }
  const next = carousel.getByRole('button', { name: '下一个角色', exact: true });
  const previous = carousel.getByRole('button', { name: '上一个角色', exact: true });
  let current = currentIndex >= 0 ? currentIndex : 0;
  for (let step = 0; current !== targetIndex && step < total; step++) {
    const direction = current < targetIndex ? 1 : -1;
    await (direction > 0 ? next : previous).click();
    current += direction;
    await cards.nth(current).and(carousel.locator('[tabindex="0"]')).waitFor({ state: 'attached' });
  }
  await cards.nth(targetIndex).and(carousel.locator('[aria-pressed="true"]')).waitFor();
}
