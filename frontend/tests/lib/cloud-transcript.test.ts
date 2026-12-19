import { beforeEach, describe, expect, mock, test } from 'bun:test';

mock.module('@tauri-apps/api/core', () => ({ invoke: mock(async () => ({ connected: true })) }));
mock.module('@tauri-apps/api/event', () => ({ listen: mock(async () => () => undefined) }));
mock.module('sonner', () => ({ toast: Object.assign(() => undefined, { loading: () => undefined, success: () => undefined, info: () => undefined, dismiss: () => undefined }) }));

const values = new Map<string, string>();
Object.defineProperty(globalThis, 'localStorage', {
  configurable: true,
  value: {
    getItem: (k: string) => (values.has(k) ? values.get(k)! : null),
    setItem: (k: string, v: string) => void values.set(k, String(v)),
    removeItem: (k: string) => void values.delete(k),
  },
});

const { cloudTranscriptEnabled, markCloudTranscriptTried, setCloudTranscriptEnabled } = await import('@/lib/cloudTranscript');

describe('cloud transcript setting', () => {
  beforeEach(() => values.clear());

  test('is on until turned off', () => {
    expect(cloudTranscriptEnabled()).toBe(true);
    setCloudTranscriptEnabled(false);
    expect(cloudTranscriptEnabled()).toBe(false);
    setCloudTranscriptEnabled(true);
    expect(cloudTranscriptEnabled()).toBe(true);
  });

  test('each meeting gets one automatic try', () => {
    expect(markCloudTranscriptTried('m1')).toBe(true);
    expect(markCloudTranscriptTried('m1')).toBe(false);
    expect(markCloudTranscriptTried('m2')).toBe(true);
  });

  test('a broken list starts over', () => {
    values.set('minuet.cloudTranscriptTried', '{oops');
    expect(markCloudTranscriptTried('m1')).toBe(true);
  });
});
