export interface ClipboardAccess {
  readText(): Promise<string>;
  writeText(value: string): Promise<void>;
}

let generation = 0;

export async function copyTextWithExpiry(
  value: string,
  clipboard: ClipboardAccess = navigator.clipboard,
  delay = 30_000,
  schedule: typeof setTimeout = setTimeout,
) {
  await clipboard.writeText(value);
  const copied = ++generation;
  const cleanup = new Promise<'cleared' | 'changed' | 'unavailable'>((resolve) => {
    schedule(() => {
      void clipboard
        .readText()
        .then(async (current) => {
          if (generation !== copied || current !== value) {
            resolve('changed');
            return;
          }
          await clipboard.writeText('');
          resolve('cleared');
        })
        .catch(() => resolve('unavailable'));
    }, delay);
  });
  return { cleanup };
}
