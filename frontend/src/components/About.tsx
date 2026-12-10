import React, { useEffect, useState } from "react";
import { invoke } from '@tauri-apps/api/core';
import { getVersion } from '@tauri-apps/api/app';
import Image from 'next/image';
import Link from 'next/link';
import { ChevronDown, Loader2 } from 'lucide-react';
import { toast } from 'sonner';

import { openReportProblem } from '@/components/ReportProblemDialog';
import { useUpdateCheckContext } from '@/components/UpdateCheckProvider';
import { getDistribution, STORE_UPDATES_NOTE } from '@/lib/distribution';
import { updateService } from '@/services/updateService';

const POINTS = [
    { title: 'Stays on your computer', text: 'Audio, transcripts and notes are stored here. Nothing goes to a server unless you connect free cloud notes, a cloud model or Sync, or send a problem report.' },
    { title: 'Any model you like', text: 'Use a free local model, or plug in your own key for Claude, OpenAI, Groq or OpenRouter.' },
    { title: 'No bot in your calls', text: 'Minuet listens to your computer audio, so it works with Zoom, Meet, Teams and phone apps.' },
    { title: 'Dictation everywhere', text: 'Hold the dictation shortcut (Ctrl+Space, or Option+Space on a Mac) in any app to talk instead of type.' },
];

export function About() {
    const [currentVersion, setCurrentVersion] = useState<string>('');
    const [build, setBuild] = useState<{ commit: string; built_at: number } | null>(null);
    const [licenses, setLicenses] = useState<string | null>(null);
    const [showLicenses, setShowLicenses] = useState(false);
    const [checking, setChecking] = useState(false);
    const [fromStore, setFromStore] = useState(false);
    const { showUpdateDialog, checkForUpdates } = useUpdateCheckContext();

    useEffect(() => {
        getDistribution().then((d) => setFromStore(d === 'store'));
    }, []);

    const checkNow = async () => {
        setChecking(true);
        try {
            const version = await checkForUpdates(true);
            if (version) {
                showUpdateDialog();
            } else {
                toast.success("You're on the newest version", { description: `Minuet ${await updateService.getCurrentVersion()}` });
            }
        } catch (error) {
            toast.error("Couldn't check for updates", { description: String(error) });
        } finally {
            setChecking(false);
        }
    };

    useEffect(() => {
        getVersion().then(setCurrentVersion).catch(console.error);
        invoke<{ commit: string; built_at: number }>('app_build_info').then(setBuild).catch(() => setBuild(null));
    }, []);

    const openSite = async () => {
        try {
            await invoke('open_external_url', { url: 'https://minuet.studiko.app' });
        } catch (error) {
            console.error('Failed to open link:', error);
        }
    };

    const toggleLicenses = async () => {
        if (!licenses) {
            try {
                setLicenses(await invoke<string>('app_licenses'));
            } catch (error) {
                setLicenses('License texts are not available in this build.');
            }
        }
        setShowLicenses((open) => !open);
    };

    return (
        <div className="max-h-[80vh] overflow-y-auto p-5 space-y-6">
            <div className="flex items-center gap-3">
                <Image src="/minuet-mark.svg" alt="" width={48} height={48} />
                <div>
                    <p className="font-display text-[28px] font-bold leading-none tracking-[-0.03em] text-ink">minuet</p>
                    {currentVersion && (
                        <p className="mt-1 font-mono text-xs text-gray-500">
                            Version {currentVersion}
                            {build && build.built_at > 0 && (
                                <> · Built {new Date(build.built_at * 1000).toLocaleString([], { month: 'short', day: 'numeric', year: 'numeric', hour: 'numeric', minute: '2-digit' })} ({build.commit})</>
                            )}
                        </p>
                    )}
                </div>
                {fromStore ? (
                    <p className="ml-auto text-sm text-gray-600">{STORE_UPDATES_NOTE}</p>
                ) : (
                <button
                    onClick={() => void checkNow()}
                    disabled={checking}
                    className="ml-auto inline-flex min-h-[36px] items-center gap-2 rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 disabled:opacity-60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
                >
                    {checking && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
                    Check for updates
                </button>
                )}
            </div>
            <p className="text-[15px] leading-relaxed text-gray-700">
                Meeting notes and dictation that run on your own computer. Jot a few words during a call and Minuet
                turns them into complete notes when it ends.
            </p>

            <ul className="divide-y divide-gray-200 rounded-xl border border-gray-200 bg-white">
                {POINTS.map((point) => (
                    <li key={point.title} className="px-4 py-3">
                        <p className="text-sm font-semibold text-ink">{point.title}</p>
                        <p className="mt-0.5 text-sm text-gray-600">{point.text}</p>
                    </li>
                ))}
            </ul>

            <Link href="/agents" className="block rounded-xl bg-sage px-4 py-3 text-sm text-ink hover:bg-[#DDE6CE]">
                <span className="font-semibold">Agents:</span> follow-ups, action items, a decision log and pre-meeting briefs, written for you.
            </Link>

            <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-gray-200 bg-paper px-4 py-3">
                <p className="text-sm text-gray-700">
                    Free beta. Something broken or confusing? Tell us and it goes straight to support.
                </p>
                <div className="flex flex-wrap gap-2">
                    <button
                        onClick={() => openReportProblem()}
                        className="inline-flex min-h-[36px] items-center rounded-full bg-ink px-4 text-sm font-semibold text-paper hover:bg-moss focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
                    >
                        Report a problem
                    </button>
                    <button
                        onClick={openSite}
                        className="inline-flex min-h-[36px] items-center rounded-full border border-gray-300 bg-white px-4 text-sm font-medium text-ink hover:bg-gray-50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-moss"
                    >
                        minuet.studiko.app
                    </button>
                </div>
            </div>

            <div className="border-t border-gray-200 pt-3">
                <button
                    onClick={toggleLicenses}
                    aria-expanded={showLicenses}
                    className="flex items-center gap-1 text-xs text-gray-500 hover:text-ink"
                >
                    Open-source licenses
                    <ChevronDown className={`h-3.5 w-3.5 transition-transform ${showLicenses ? 'rotate-180' : ''}`} />
                </button>
                {showLicenses && (
                    <pre className="mt-2 max-h-60 overflow-y-auto whitespace-pre-wrap rounded-lg bg-gray-50 p-3 font-mono text-[11px] leading-relaxed text-gray-600">
                        {licenses}
                    </pre>
                )}
                <p className="mt-2 text-xs text-gray-500">A Studiko project, published by StudiUp, LLC.</p>
            </div>
        </div>
    );
}
