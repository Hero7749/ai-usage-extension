import { describe, it } from 'node:test';
import assert from 'node:assert/strict';
import { loadTypeScript } from './helpers/load-typescript.js';

const ORIGINS = { gemini: 'https://gemini.google.com/*', muse: 'https://muse.ai/*' };

function harness({ granted = [], registered = [] }) {
  const scripts = [...registered];
  const chrome = {
    permissions: {
      contains: async ({ origins }) => origins.every((origin) => granted.includes(origin)),
    },
    scripting: {
      getRegisteredContentScripts: async ({ ids }) => scripts.filter((s) => ids.includes(s.id)),
      registerContentScripts: async (list) => scripts.push(...list),
      unregisterContentScripts: async ({ ids }) => {
        for (const id of ids)
          scripts.splice(
            scripts.findIndex((s) => s.id === id),
            1,
          );
      },
    },
  };
  const { syncOptionalOverlayScripts } = loadTypeScript('src/background/optionalOverlays.ts', {
    globals: { chrome },
  });
  return { syncOptionalOverlayScripts, scripts };
}

describe('optional overlay registration', () => {
  it('registers the Gemini overlay once Gemini access is granted, even when synced twice', async () => {
    const { syncOptionalOverlayScripts, scripts } = harness({ granted: [ORIGINS.gemini] });
    await Promise.all([syncOptionalOverlayScripts(), syncOptionalOverlayScripts()]);
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].id, 'gemini-overlay');
    assert.deepEqual(structuredClone(scripts[0].matches), [ORIGINS.gemini]);
    assert.deepEqual(structuredClone(scripts[0].js), ['src/content/index.js']);
  });

  it('registers the Muse overlay on its own access', async () => {
    const { syncOptionalOverlayScripts, scripts } = harness({ granted: [ORIGINS.muse] });
    await syncOptionalOverlayScripts();
    assert.equal(scripts.length, 1);
    assert.equal(scripts[0].id, 'muse-overlay');
    assert.deepEqual(structuredClone(scripts[0].matches), [ORIGINS.muse]);
  });

  it('unregisters each overlay when its access is removed', async () => {
    const { syncOptionalOverlayScripts, scripts } = harness({
      granted: [ORIGINS.muse],
      registered: [{ id: 'gemini-overlay' }, { id: 'muse-overlay' }],
    });
    await syncOptionalOverlayScripts();
    assert.deepEqual(
      scripts.map((s) => s.id),
      ['muse-overlay'],
    );
  });
});
