import { PROVIDER_ORIGINS, hasProviderAccess } from '../shared/permissions';
import type { OverlayProviderId } from '../shared/types';

/**
 * Overlays whose site access is optional. They are registered with
 * `chrome.scripting.registerContentScripts` once the user grants that access, rather than
 * declared in the manifest, and unregistered when it is removed.
 */
const OPTIONAL_OVERLAYS: Array<{ provider: OverlayProviderId; id: string }> = [
  { provider: 'gemini', id: 'gemini-overlay' },
  { provider: 'muse', id: 'muse-overlay' },
];

let syncQueue: Promise<void> = Promise.resolve();

const syncOne = async ({ provider, id }: (typeof OPTIONAL_OVERLAYS)[number]): Promise<void> => {
  const granted = await hasProviderAccess(provider);
  const registered = await chrome.scripting.getRegisteredContentScripts({ ids: [id] });
  if (granted && !registered.length) {
    await chrome.scripting.registerContentScripts([
      {
        id,
        matches: PROVIDER_ORIGINS[provider] ?? [],
        js: ['src/content/index.js'],
        css: ['src/content/styles/overlay.css'],
        runAt: 'document_idle',
      },
    ]);
  } else if (!granted && registered.length) {
    await chrome.scripting.unregisterContentScripts({ ids: [id] });
  }
};

const sync = async (): Promise<void> => {
  for (const overlay of OPTIONAL_OVERLAYS) await syncOne(overlay);
};

export const syncOptionalOverlayScripts = (): Promise<void> => {
  syncQueue = syncQueue.catch(() => undefined).then(sync);
  return syncQueue;
};
