import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTypeScript } from './helpers/load-typescript.js';

const ACTION_ID = '40b8543b16fd341fb0eabb78dda06647b09e0e8472';
const NEW_ACTION_ID = '40c0ffee16fd341fb0eabb78dda06647b09e0e8999';

const subscription = (overrides = {}) => ({
  subscriptionType: 'FREE',
  tier: { tierId: 'hatch_free', name: 'Muse Free', tierCode: 'HATCH_FREE', isPaid: false, rank: 0 },
  usage: { state: 'METERED', percentUsed: 100, resetsAt: 1797517201, quotaStatus: 'SUFFICIENT' },
  topupBalance: 1199199421,
  topupTotal: 1200000000,
  topupRowLabel: 'Extra tokens',
  topupRowValueLabel: '0% used (29.9B tokens left)',
  ...overrides,
});

/** The React Server Components reply muse.ai sends for `fetchSubscriptionAction`. */
const rsc = (sub = subscription()) =>
  `0:{"a":"$@1","q":"","i":false}\n1:${JSON.stringify({ success: true, subscription: sub })}\n`;

const pageResult = (body = rsc(), actionId = ACTION_ID) => ({
  actionId,
  status: 200,
  contentType: 'text/x-component',
  body,
});

function harness({
  granted = true,
  tabs = [{ id: 7, status: 'complete' }],
  results = [],
  cachedId = null,
} = {}) {
  const injected = [];
  const writes = [];
  let call = 0;
  const chrome = {
    permissions: { contains: async () => granted },
    tabs: { query: async () => tabs },
    scripting: {
      executeScript: async (details) => {
        injected.push(details);
        const result = results[call++];
        if (result instanceof Error) throw result;
        return result === undefined ? [] : [{ result }];
      },
    },
    storage: {
      local: {
        get: async () => (cachedId ? { muse_action_id: cachedId } : {}),
        set: async (value) => writes.push(value),
      },
    },
  };
  const { UsageService } = loadTypeScript('src/background/services/UsageService.ts', {
    globals: { chrome },
  });
  return { UsageService, injected, writes };
}

describe('muse usage', () => {
  it('reads the weekly limit, plan and extra-token balance from an open muse.ai tab', async () => {
    const { UsageService, injected, writes } = harness({ results: [pageResult()] });
    const usage = await UsageService.fetchMuseUsage();

    assert.equal(usage.plan, 'Muse Free');
    assert.equal(usage.session.available, false);
    assert.equal(usage.weekly.percentage, 100);
    assert.equal(usage.weekly.resetsAt, new Date(1797517201 * 1000).toISOString());
    assert.equal(usage.status, 'critical');
    assert.equal(usage.models.length, 0);
    assert.equal(usage.summary, 'Extra tokens · 0% used (29.9B tokens left)');

    assert.equal(injected.length, 1);
    assert.equal(injected[0].target.tabId, 7);
    assert.equal(injected[0].world, 'MAIN');
    assert.deepEqual([...injected[0].args], [null, 'fetchSubscriptionAction']);
    assert.equal(writes.length, 1);
    assert.equal(writes[0].muse_action_id, ACTION_ID);
  });

  it('passes the cached action id to the page and does not store it again', async () => {
    const { UsageService, injected, writes } = harness({
      cachedId: ACTION_ID,
      results: [pageResult()],
    });
    await UsageService.fetchMuseUsage();
    assert.equal(injected[0].args[0], ACTION_ID);
    assert.deepEqual(writes, []);
  });

  it('does nothing without muse.ai access', async () => {
    const { UsageService, injected } = harness({ granted: false });
    assert.equal(await UsageService.fetchMuseUsage(), null);
    assert.equal(injected.length, 0);
  });

  it('keeps the last snapshot when no usable muse.ai tab is open', async () => {
    const { UsageService, injected } = harness({
      tabs: [
        { id: 1, status: 'loading' },
        { id: 2, status: 'complete', discarded: true },
      ],
    });
    assert.equal(await UsageService.fetchMuseUsage(), null);
    assert.equal(injected.length, 0);
  });

  it('falls through to the next tab when one cannot answer', async () => {
    const { UsageService, injected } = harness({
      tabs: [
        { id: 1, status: 'complete' },
        { id: 2, status: 'complete' },
      ],
      results: [new Error('Cannot access contents of the page'), pageResult()],
    });
    const usage = await UsageService.fetchMuseUsage();
    assert.equal(usage.weekly.percentage, 100);
    assert.deepEqual(
      injected.map((details) => details.target.tabId),
      [1, 2],
    );
  });

  it('words the extra-token balance itself when Muse sends no label', async () => {
    const { UsageService } = harness({
      results: [
        pageResult(
          rsc(subscription({ topupRowValueLabel: null, topupBalance: 300, topupTotal: 1200 })),
        ),
      ],
    });
    const usage = await UsageService.fetchMuseUsage();
    assert.equal(usage.summary, 'Extra tokens · 75% used');
  });

  it('shows only the weekly limit when there is no extra-token balance', async () => {
    const { UsageService } = harness({
      results: [
        pageResult(
          rsc(subscription({ topupRowValueLabel: null, topupBalance: null, topupTotal: 0 })),
        ),
      ],
    });
    const usage = await UsageService.fetchMuseUsage();
    assert.equal(usage.summary, undefined);
    assert.equal(usage.weekly.percentage, 100);
  });

  it('ignores replies without a subscription and does not cache their id', async () => {
    const { UsageService, writes } = harness({
      results: [pageResult('0:{"a":"$@1"}\n1:{"success":false}\n', NEW_ACTION_ID)],
    });
    assert.equal(await UsageService.fetchMuseUsage(), null);
    assert.deepEqual(writes, []);
  });
});

describe('muse in-page reader', () => {
  const scriptUrl = 'https://muse.ai/_next/static/immutable/chunks/3x99s6d03uanp.js';
  const chunk = (id) =>
    `e=>{"use strict";var t=e.i(395551);let n=(0,t.createServerReference)("${id}",t.callServer,void 0,t.findSourceMapURL,"fetchSubscriptionAction");e.s(["f",0,n])}`;

  function pageHarness({ liveId = NEW_ACTION_ID, scriptId = NEW_ACTION_ID } = {}) {
    const requests = [];
    const fetch = async (url, init = {}) => {
      requests.push({ url, init });
      if (url === scriptUrl) return { text: async () => chunk(scriptId) };
      const ok = init.headers?.['Next-Action'] === liveId;
      return {
        status: ok ? 200 : 404,
        headers: { get: () => (ok ? 'text/x-component' : 'text/html') },
        text: async () => (ok ? rsc() : '<html>not found</html>'),
      };
    };
    const globals = {
      fetch,
      location: { origin: 'https://muse.ai', pathname: '/thread/abc' },
      performance: {
        getEntriesByType: () => [{ name: scriptUrl }, { name: 'https://other.example/x.js' }],
      },
      document: { scripts: [] },
    };
    const { readMuseSubscriptionInPage } = loadTypeScript(
      'src/background/services/UsageService.ts',
      {
        globals: { chrome: {}, ...globals },
      },
    );
    return { read: readMuseSubscriptionInPage, requests };
  }

  it('reuses a cached id that still answers, without scanning scripts', async () => {
    const { read, requests } = pageHarness({ liveId: ACTION_ID });
    const result = await read(ACTION_ID, 'fetchSubscriptionAction');
    assert.equal(result.status, 200);
    assert.equal(result.actionId, ACTION_ID);
    assert.equal(requests.length, 1);
    assert.equal(requests[0].url, '/thread/abc');
    assert.equal(requests[0].init.method, 'POST');
    assert.equal(requests[0].init.headers['Next-Action'], ACTION_ID);
    assert.equal(requests[0].init.body, '[{"includeAgreement":true}]');
  });

  it('finds the new id in loaded scripts after a muse.ai deploy', async () => {
    const { read, requests } = pageHarness();
    const result = await read(ACTION_ID, 'fetchSubscriptionAction');
    assert.equal(result.status, 200);
    assert.equal(result.actionId, NEW_ACTION_ID);
    assert.deepEqual(
      requests.map((request) => request.url),
      ['/thread/abc', scriptUrl, '/thread/abc'],
    );
  });

  it('reports no id when the scripts do not reference the action', async () => {
    const { read } = pageHarness({ scriptId: 'nothex' });
    const result = await read(null, 'fetchSubscriptionAction');
    assert.equal(result.actionId, null);
    assert.equal(result.status, 0);
  });
});
