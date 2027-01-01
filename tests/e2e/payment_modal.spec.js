// Payment modal contract: one shell, no nested page, stable focus and safe close.
const { test, expect } = require('@playwright/test');
const { login } = require('./auth-helper.cjs');

test('record payment opens as a self-contained wizard at phone width', async ({ page }) => {
  await page.setViewportSize({ width: 375, height: 760 });
  await login(page, 'accountant');
  await page.goto('/finance');
  const trigger = page.locator('a[data-modal-page="Record fee payment"]').first();
  await expect(trigger).toBeVisible();
  await trigger.click();

  const dialog = page.locator('dialog.v2-workspace-dialog--payment');
  await expect(dialog).toBeVisible();
  await expect(dialog.locator('.v2-workspace-dialog__bar')).toHaveCount(1);
  await expect(dialog.locator('.v2-workspace-dialog__close')).toHaveCount(1);
  await expect(dialog.locator('iframe')).toHaveCount(0);
  await expect(dialog.getByRole('link', { name: /Back to Finance/i })).toHaveCount(0);
  await expect(dialog.locator('[data-wizard-step-label]')).toHaveText('Step 1 of 3');
  await dialog.screenshot({ path: 'docs/screens/payment-modal-phone-light.png' });

  const learnerSearch = dialog.locator('#learner_search');
  const learnerOption = await dialog.locator('#learner-options option').first().getAttribute('value');
  await learnerSearch.fill(learnerOption);
  await learnerSearch.dispatchEvent('change');
  await expect(dialog.locator('#learner_id')).not.toHaveValue('');
  await dialog.locator('[data-wizard-next]').click();
  await expect(dialog.locator('[data-wizard-step-label]')).toHaveText('Step 2 of 3');
  await dialog.locator('#amount').fill('250');
  await dialog.locator('[data-wizard-back]').click();
  await expect(dialog.locator('[data-wizard-step-label]')).toHaveText('Step 1 of 3');
  await dialog.locator('[data-wizard-next]').click();
  await expect(dialog.locator('[data-wizard-step-label]')).toHaveText('Step 2 of 3');
  await expect(dialog.locator('#amount')).toHaveValue('250');
  await dialog.screenshot({ path: 'docs/screens/payment-modal-phone-step-two.png' });

  await page.evaluate(() => { document.documentElement.dataset.theme = 'dark'; });
  await dialog.screenshot({ path: 'docs/screens/payment-modal-phone-dark.png' });
  await page.evaluate(() => { document.documentElement.dataset.theme = 'light'; });

  await dialog.locator('.v2-workspace-dialog__close').click();
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(dialog).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(dialog).toBeVisible();
  await page.locator('dialog.v2-workspace-dialog--payment').click({ position: { x: 2, y: 2 } });
  await expect(dialog).toHaveCount(0);
  await expect(trigger).toBeFocused();

  await trigger.click();
  await expect(dialog).toBeVisible();
  await page.goBack();
  await expect(dialog).toHaveCount(0);
  await expect(page).toHaveURL(/\/finance$/);
  await expect(trigger).toBeFocused();
});
