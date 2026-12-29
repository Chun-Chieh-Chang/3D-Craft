import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { createBrowserProject, deleteBrowserProject, EXPORT_REMINDER_DAYS, exportDue, noteExport } from '../../apps/web/src/browserProjects';

const DAY = 86_400_000;
const NOW = Date.UTC(2026, 11, 29);

/** Folders by name: as much of the browser's own file system as making and deleting a project uses. */
const folder = () => {
  const inside = new Map<string, unknown>();
  const self = {
    kind: 'directory',
    entries: async function* () { yield* inside.entries(); },
    getDirectoryHandle: async (name: string, options?: { create?: boolean }) => {
      if (!inside.has(name)) {
        if (!options?.create) throw new DOMException('none', 'NotFoundError');
        inside.set(name, folder());
      }
      return inside.get(name);
    },
    removeEntry: async (name: string) => void inside.delete(name),
  };
  return self;
};

describe('the reminder to export a project kept in the browser', () => {
  beforeEach(() => {
    const kept = new Map<string, string>();
    const root = folder();
    vi.stubGlobal('localStorage', { getItem: (k: string) => kept.get(k) ?? null, setItem: (k: string, v: string) => void kept.set(k, v), removeItem: (k: string) => void kept.delete(k) });
    vi.stubGlobal('navigator', { storage: { getDirectory: async () => root } });
    vi.useFakeTimers({ now: NOW, toFake: ['Date'] });
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  it('does not come for a project just made, and comes once it is over a week old', async () => {
    await createBrowserProject('案子');
    expect(exportDue('案子')).toBe(false);
    expect(exportDue('案子', NOW + EXPORT_REMINDER_DAYS * DAY)).toBe(false);
    expect(exportDue('案子', NOW + EXPORT_REMINDER_DAYS * DAY + 1)).toBe(true);
  });

  it('counts a project made before the date was kept from the first time it is asked about', () => {
    expect(exportDue('舊案子', NOW)).toBe(false);
    expect(exportDue('舊案子', NOW + 6 * DAY)).toBe(false);
    expect(exportDue('舊案子', NOW + 8 * DAY)).toBe(true);
  });

  it('counts from the last export once there is one', async () => {
    await createBrowserProject('案子');
    noteExport('案子', NOW + 8 * DAY);
    expect(exportDue('案子', NOW + 9 * DAY)).toBe(false);
    expect(exportDue('案子', NOW + 16 * DAY)).toBe(true);
  });

  it('starts again for a new project with the name of a deleted one', async () => {
    await createBrowserProject('案子');
    await deleteBrowserProject('案子');
    vi.setSystemTime(NOW + 30 * DAY);
    await createBrowserProject('案子');
    expect(exportDue('案子')).toBe(false);
  });
});
