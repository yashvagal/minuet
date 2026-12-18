import { describe, expect, test } from 'bun:test';
import { startHelp } from '../../src/lib/recordingStartHelp';
import { errorMessage } from '../../src/lib/errorMessage';

describe('recording start help', () => {
  test('a finished trial points to the license key, with the real reason kept', () => {
    const help = startHelp('Your 7-day free trial has ended. Get Minuet ($10 a month or $96 a year), or add your license key, in Settings > General. Your meetings are all still here.', true);
    expect(help.title).toBe('Your free trial has ended');
    expect(help.fixes[0]).toBe('license');
    expect(help.reason).toContain('free trial has ended');
  });

  test('microphone problems offer another mic and the privacy settings', () => {
    const help = startHelp("Failed to start recording: Could not open the microphone 'AirPods Pro': stream config not supported", true);
    expect(help.fixes).toEqual(['micChoice', 'micPrivacy', 'retry', 'report']);
    expect(help.reason.startsWith('Could not open the microphone')).toBe(true);
  });

  test('a denied permission is about access, not the device', () => {
    expect(startHelp('Microphone access required: Microphone permission not granted.', true).fixes[0]).toBe('micPrivacy');
  });

  test('speech model failures send you to Transcription', () => {
    expect(startHelp('TRANSCRIPTION_RUNTIME_INITIALIZATION_FAILED', false).fixes[0]).toBe('speechModel');
    expect(startHelp('Failed to initialize Parakeet speech recognition: missing file', true).fixes[0]).toBe('speechModel');
  });

  test('system audio on a Mac points to Screen & System Audio Recording', () => {
    expect(startHelp('Failed to create Core Audio capture: Failed to create process tap: -1', true).fixes[0]).toBe('systemAudioPrivacy');
  });

  test('anything unknown still shows what Minuet got', () => {
    const help = startHelp('Something odd: code 42', false);
    expect(help.fixes).toContain('report');
    expect(help.reason).toBe('Something odd: code 42');
  });
});

describe('errorMessage', () => {
  test('keeps the text of string rejections from Tauri commands', () => {
    expect(errorMessage('Your 7-day free trial has ended.', 'Summary generation failed.')).toBe('Your 7-day free trial has ended.');
    expect(errorMessage(new Error('boom'), 'fallback')).toBe('boom');
    expect(errorMessage({ message: 'from an object' }, 'fallback')).toBe('from an object');
    expect(errorMessage(undefined, 'fallback')).toBe('fallback');
    expect(errorMessage('   ', 'fallback')).toBe('fallback');
  });
});
