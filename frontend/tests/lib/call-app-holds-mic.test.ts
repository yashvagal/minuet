import { describe, expect, test } from 'bun:test';

import { callAppHoldsMic } from '@/lib/workspace/meetingDetect';

describe('a call app holds the mic', () => {
  test('call apps and browsers count', () => {
    expect(callAppHoldsMic({ in_use: true, apps: ['Zoom'] }, [])).toBe(true);
    expect(callAppHoldsMic({ in_use: true, apps: ['brave'] }, [])).toBe(true);
    expect(callAppHoldsMic({ in_use: true, apps: ['us.zoom.xos'] }, [])).toBe(true);
  });

  test('other apps that keep the mic open do not', () => {
    expect(callAppHoldsMic({ in_use: true, apps: ['Granola'] }, [])).toBe(false);
    expect(callAppHoldsMic({ in_use: true, apps: ['com.granola.app'] }, [])).toBe(false);
    expect(callAppHoldsMic({ in_use: true, apps: ['NVIDIA Broadcast', 'krisp'] }, [])).toBe(false);
    expect(callAppHoldsMic({ in_use: true, apps: ['Granola', 'chrome'] }, [])).toBe(true);
  });

  test('a muted app does not count', () => {
    expect(callAppHoldsMic({ in_use: true, apps: ['Discord'] }, ['discord'])).toBe(false);
  });

  test('without a list of apps, any use counts', () => {
    expect(callAppHoldsMic({ in_use: true, apps: [] }, [])).toBe(true);
    expect(callAppHoldsMic({ in_use: false }, [])).toBe(false);
  });
});
