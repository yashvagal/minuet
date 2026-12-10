'use client';

import { useEffect } from 'react';
import { listen } from '@tauri-apps/api/event';
import { usePathname, useRouter } from 'next/navigation';
import { toast } from 'sonner';
import { markAutoNotesPending } from '@/lib/autoNotes';

/** Brings up the captions page when Rondo opens a minuet:// link, and opens the meeting when the call is saved. */
export function RondoTapListener() {
  const router = useRouter();
  const pathname = usePathname();

  useEffect(() => {
    const subs = [
      listen('rondo-tap-request', () => {
        if (pathname !== '/rondo') router.push('/rondo');
      }),
      listen<{ meetingId: string }>('rondo-tap-saved', (e) => {
        const id = e.payload.meetingId;
        markAutoNotesPending(id);
        toast.success('Rondo call saved. Writing the notes now.');
        router.push(`/meeting-details?id=${id}&source=recording`);
      }),
    ];
    return () => {
      subs.forEach((p) => p.then((off) => off()));
    };
  }, [router, pathname]);

  return null;
}
