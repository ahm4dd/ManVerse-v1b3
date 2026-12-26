import { describe, expect, it } from 'vitest';
import { getProviderErrorInfo, getProviderStatusMeta } from './provider-status';

describe('getProviderErrorInfo', () => {
  it('explains missing system browser and solver options clearly', () => {
    const byCode = getProviderErrorInfo({
      status: 503,
      code: 'BROWSER_UNAVAILABLE',
      message: 'Service unavailable',
    });
    expect(byCode.label).toBe('Browser missing');
    expect(byCode.message).toMatch(/Microsoft Edge/i);
    expect(byCode.message).toMatch(/Google Chrome/i);
    expect(byCode.message).toMatch(/PUPPETEER_EXECUTABLE_PATH/);

    const byMessage = getProviderErrorInfo({
      message: 'No system Chromium/Chrome/Edge executable found',
    });
    expect(byMessage.label).toBe('Browser missing');

    const meta = getProviderStatusMeta('failed', byCode);
    expect(meta.label).toBe('Browser missing');
    expect(meta.tone).toBe('failed');
  });
});
