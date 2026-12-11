import { afterEach, expect, it, vi } from 'vitest';
import { copyTextWithExpiry, type ClipboardAccess } from '../src/lib/temporary-clipboard.js';

afterEach(() => vi.useRealTimers());

it('clears the copied value after expiry only while it is still on the clipboard', async () => {
  vi.useFakeTimers();
  let value = '';
  const clipboard: ClipboardAccess = {
    readText: async () => value,
    writeText: async (next) => {
      value = next;
    },
  };
  const { cleanup } = await copyTextWithExpiry('secret value', clipboard, 30_000);
  expect(value).toBe('secret value');
  await vi.advanceTimersByTimeAsync(30_000);
  await expect(cleanup).resolves.toBe('cleared');
  expect(value).toBe('');
});

it('leaves newer clipboard content untouched', async () => {
  vi.useFakeTimers();
  let value = '';
  const clipboard: ClipboardAccess = {
    readText: async () => value,
    writeText: async (next) => {
      value = next;
    },
  };
  const { cleanup } = await copyTextWithExpiry('first', clipboard, 30_000);
  value = 'second';
  await vi.advanceTimersByTimeAsync(30_000);
  await expect(cleanup).resolves.toBe('changed');
  expect(value).toBe('second');
});

it('reports when clipboard read permission prevents safe cleanup', async () => {
  vi.useFakeTimers();
  const clipboard: ClipboardAccess = {
    readText: async () => {
      throw new Error('permission denied');
    },
    writeText: async () => {},
  };
  const { cleanup } = await copyTextWithExpiry('secret', clipboard, 30_000);
  await vi.advanceTimersByTimeAsync(30_000);
  await expect(cleanup).resolves.toBe('unavailable');
});
