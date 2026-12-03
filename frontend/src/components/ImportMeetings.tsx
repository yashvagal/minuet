'use client';

import { useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { FileUp, Loader2 } from 'lucide-react';
import { useSidebar } from '@/components/Sidebar/SidebarProvider';
import { parseImport } from '@/lib/workspace/importParse';
import { readWorkspace } from '@/lib/workspace/store';

type PickedFile = { name: string; text: string };

/** Settings > General: bring past meetings over from Granola, Otter or caption files. */
export function ImportMeetings() {
  const { refetchMeetings } = useSidebar();
  const [busy, setBusy] = useState<string | null>(null);
  const [result, setResult] = useState<{ imported: number; problems: string[] } | null>(null);

  const run = async () => {
    setResult(null);
    setBusy('Choosing files...');
    try {
      const [files, problems] = await invoke<[PickedFile[], string[]]>('import_pick_files');
      if (!files.length && !problems.length) return;
      const myName = readWorkspace('profile').name;
      let imported = 0;
      for (const [i, file] of files.entries()) {
        setBusy(`Importing ${i + 1} of ${files.length}...`);
        try {
          const meeting = parseImport(file.name, file.text, myName);
          await invoke('import_meeting', { meeting });
          imported++;
        } catch (error) {
          problems.push(`${file.name}: ${error instanceof Error ? error.message : String(error)}`);
        }
      }
      setResult({ imported, problems });
      if (imported) {
        await refetchMeetings();
        toast.success(`Imported ${imported} meeting${imported === 1 ? '' : 's'}`);
      }
    } catch (error) {
      toast.error("Couldn't import", { description: String(error) });
    } finally {
      setBusy(null);
    }
  };

  return (
    <div className="mt-4 max-w-3xl rounded-xl border border-gray-200 bg-white p-5">
      <div className="flex flex-wrap items-start justify-between gap-4 sm:flex-nowrap">
        <div className="min-w-0 flex-1">
          <p className="text-sm font-medium text-ink">Bring your meetings over</p>
          <p className="mt-1 text-sm text-gray-600">
            Import notes and transcripts from Granola (copy or export a note as Markdown), Otter (Export, then TXT with speaker
            names and timestamps), or any SRT, VTT, Markdown or text file. Each file becomes a meeting with its original date,
            so Ask, People and Promises can use it.
          </p>
        </div>
        <button
          type="button"
          onClick={() => void run()}
          disabled={busy !== null}
          className="inline-flex h-9 shrink-0 items-center gap-2 rounded-full bg-ink px-4 text-sm font-semibold text-paper hover:bg-[#2B3A2F] focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss focus-visible:ring-offset-2 disabled:opacity-60"
        >
          {busy ? <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" /> : <FileUp className="h-4 w-4" aria-hidden="true" />}
          {busy ?? 'Choose files'}
        </button>
      </div>
      {result && (
        <div className="mt-3 text-sm text-gray-700" role="status">
          <p>
            {result.imported ? `Imported ${result.imported} meeting${result.imported === 1 ? '' : 's'}.` : 'Nothing was imported.'}
          </p>
          {result.problems.length > 0 && (
            <ul className="mt-1 list-disc pl-5 text-gray-600">
              {result.problems.slice(0, 8).map((p) => (
                <li key={p}>{p}</li>
              ))}
              {result.problems.length > 8 && <li>{result.problems.length - 8} more</li>}
            </ul>
          )}
        </div>
      )}
    </div>
  );
}
