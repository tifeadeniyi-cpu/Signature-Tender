import { test } from '@playwright/test';
import { signUpWithWorkspace } from '../e2e/auth';

async function doc(title: string, pages: number) {
  const { PDFDocument, StandardFonts, rgb } = await import('pdf-lib');
  const d = await PDFDocument.create();
  const f = await d.embedFont(StandardFonts.TimesRoman);
  const b = await d.embedFont(StandardFonts.TimesRomanBold);
  for (let i = 0; i < pages; i++) {
    const p = d.addPage([612, 792]);
    p.drawText(title, { x: 72, y: 700, size: 22, font: b, color: rgb(0.05, 0.1, 0.2) });
    for (let l = 0; l < 22; l++)
      p.drawText('This agreement is made between Northstar Consulting and the client named below.', { x: 72, y: 660 - l * 22, size: 10, font: f });
  }
  return Buffer.from(await d.save());
}

test('capture marketing screenshots', async ({ page }) => {
  test.setTimeout(240_000);
  await page.setViewportSize({ width: 1280, height: 800 });
  await signUpWithWorkspace(page, 'Jordan Ellis', 'Northstar Consulting Demo');
  for (const [t, n, type] of [
    ['Partnership Agreement', 8, 'agreement'],
    ['Vendor Contract', 6, 'contract'],
    ['Project Proposal', 12, 'other'],
    ['NDA — Client', 3, 'nda'],
    ['Sales Agreement', 5, 'agreement'],
  ] as const) {
    const res = await page.request.post('/api/documents', {
      multipart: { file: { name: `${t}.pdf`, mimeType: 'application/pdf', buffer: await doc(t, n) }, title: t, documentType: type },
    });
    if (!res.ok()) throw new Error(await res.text());
  }
  // One real tool run so activity shows.
  await page.goto('/app/tools/merge');
  await page.locator('input[type=file]').setInputFiles([
    { name: 'Sales Agreement.pdf', mimeType: 'application/pdf', buffer: await doc('Sales Agreement', 2) },
    { name: 'Schedule A.pdf', mimeType: 'application/pdf', buffer: await doc('Schedule A', 1) },
  ]);
  await page.getByText('Schedule A.pdf').waitFor();
  await page.getByRole('button', { name: 'Merge PDFs' }).click();
  await page.getByRole('heading', { name: 'Your PDF is ready' }).waitFor();

  const clean = async () => {
    await page.addStyleTag({ content: '[role=status]:has-text("environment"){display:none!important}' });
    await page.evaluate(() => {
      document.querySelectorAll('div,p').forEach((el) => {
        if (/Development environment|Staging environment|Staging preview\./.test(el.textContent ?? '') && el.children.length < 3 && (el.textContent ?? '').length < 220) (el as HTMLElement).style.display = 'none';
      });
      document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss the custom signature offer"]')?.click();
      document.querySelectorAll('nextjs-portal').forEach((e) => e.remove());
    });
    await page.waitForTimeout(800);
  };
  const shot = async (url: string, file: string) => {
    const ctx = await page.context().browser()!.newContext({ viewport: { width: 1280, height: 800 }, deviceScaleFactor: 2, storageState: await page.context().storageState() });
    const p = await ctx.newPage();
    await p.goto(url);
    await p.waitForLoadState('networkidle');
    const prev = page;
    // reuse cleaner on this page
    await p.evaluate(() => {
      document.querySelectorAll('div,p').forEach((el) => {
        if (/Development environment|Staging environment|Staging preview\./.test(el.textContent ?? '') && el.children.length < 3 && (el.textContent ?? '').length < 220) (el as HTMLElement).style.display = 'none';
      });
      document.querySelector<HTMLButtonElement>('button[aria-label="Dismiss the custom signature offer"]')?.click();
      document.querySelectorAll('nextjs-portal').forEach((e) => e.remove());
    });
    await p.waitForTimeout(1000);
    await p.screenshot({ path: file });
    await ctx.close();
    void prev;
  };
  void clean;
  await shot('/app', 'public/marketing/app-dashboard@2x.png');
  await shot('/app/tools', 'public/marketing/app-tools@2x.png');
});
