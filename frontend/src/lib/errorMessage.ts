/**
 * The readable text of a failure. Tauri commands reject with a plain string, not an Error, so the common
 * `err instanceof Error ? err.message : 'Something failed'` threw away the real reason (for example "Your 7-day
 * free trial has ended...") and showed only the fallback.
 */
export function errorMessage(err: unknown, fallback: string): string {
  if (typeof err === 'string' && err.trim()) return err.trim();
  if (err instanceof Error && err.message.trim()) return err.message.trim();
  if (err && typeof err === 'object' && 'message' in err) {
    const message = (err as { message: unknown }).message;
    if (typeof message === 'string' && message.trim()) return message.trim();
  }
  return fallback;
}
