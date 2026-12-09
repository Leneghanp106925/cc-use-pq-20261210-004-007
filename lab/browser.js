import { chromium } from 'playwright-core';
import { coverageEntries, layoutScore, summarize } from './metric.js';

function inPage() {
  performance.setResourceTimingBufferSize(400);
  window.layoutShifts = [];
  new PerformanceObserver(list => {
    for (const entry of list.getEntries()) {
      window.layoutShifts.push({ startTime: entry.startTime, value: entry.value, hadRecentInput: entry.hadRecentInput });
    }
  }).observe({ type: 'layout-shift', buffered: true });
}

export async function launch() {
  return chromium.launch({
    headless: true, executablePath: process.env.CHROMIUM_PATH ?? chromium.executablePath(),
    args: ['--no-sandbox', '--disable-dev-shm-usage', '--disable-background-networking'],
  });
}

export async function record(engine, origin, scenario, narrow) {
  const context = await engine.newContext(narrow ?
    { viewport: { width: 390, height: 844 }, isMobile: true, hasTouch: true } :
    { viewport: { width: 1320, height: 900 } });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(8000);
    const errors = [];
    page.on('pageerror', error => errors.push(error.message));
    await page.addInitScript(inPage);
    const session = await context.newCDPSession(page);
    await session.send('Network.enable');
    await session.send('Network.setCacheDisabled', { cacheDisabled: true });
    if (narrow) {
      await session.send('Network.emulateNetworkConditions',
        { offline: false, latency: 50, downloadThroughput: 720000, uploadThroughput: 270000 });
      await session.send('Emulation.setCPUThrottlingRate', { rate: 3 });
    }
    await page.coverage.startJSCoverage({ resetOnNavigation: false });
    const marks = [];
    async function stage(view) {
      await page.locator('[data-view="' + view + '"]').waitFor();
      marks.push({ view, time: await page.evaluate(() => performance.now()) });
    }
    let actual;
    try {
      actual = await scenario(page, context, stage);
    } catch (error) {
      const text = await page.locator('main').innerText().catch(() => '');
      throw new Error(page.url() + '\n' + text + '\n' + errors.join('\n'), { cause: error });
    }
    const timings = await page.evaluate(() => ({
      entries: performance.getEntriesByType('resource').map(entry => entry.toJSON()),
      shifts: window.layoutShifts,
      screens: { width: window.innerWidth, content: document.documentElement.scrollWidth },
      marks: performance.getEntriesByType('mark').map(row => ({ name: row.name, time: row.startTime })),
    }));
    const coverage = await page.coverage.stopJSCoverage();
    return {
      chromium: engine.version(), narrow, actual, errors,
      stages: marks.map(({ view, time }, index) => {
        const lower = marks[index - 1]?.time ?? 0;
        return { view, elapsed: Math.round(time - lower), ...summarize(timings.entries, lower, time) };
      }),
      coverage: coverageEntries(coverage, origin),
      layoutShift: layoutScore(timings.shifts), screens: timings.screens, marks: timings.marks,
    };
  } finally {
    await context.close();
  }
}
