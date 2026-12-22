'use client';

import { useEffect, useState } from 'react';
import { invoke } from '@tauri-apps/api/core';
import { toast } from 'sonner';
import { errorMessage } from '@/lib/errorMessage';
import { CheckCircle2, ExternalLink, Loader2 } from 'lucide-react';

import { Input } from '@/components/ui/input';
import { SettingRow, SettingsCard, primaryButtonClass, secondaryButtonClass } from '@/components/settings/SettingsUI';
import { Switch } from '@/components/ui/switch';
import { cloudTranscriptEnabled, cloudTranscriptSetting, setCloudTranscriptEnabled } from '@/lib/cloudTranscript';
import { openExternal } from '@/components/workspace/CalendarConnect';

type Status = { connected: boolean; account_name: string | null; token_hint: string | null };
type ModelConfig = { provider: string; model: string; whisperModel?: string; ollamaEndpoint?: string | null };

const LAST_LOCAL = 'minuetLastLocalModel';

async function currentConfig(): Promise<ModelConfig | null> {
  try {
    return await invoke<ModelConfig | null>('api_get_model_config');
  } catch {
    return null;
  }
}

async function saveProvider(provider: string, model: string, base: ModelConfig | null) {
  await invoke('api_save_model_config', {
    provider,
    model,
    whisperModel: base?.whisperModel ?? 'large-v3',
    apiKey: null,
    ollamaEndpoint: null,
  });
  const { emit } = await import('@tauri-apps/api/event');
  await emit('model-config-updated', { provider, model });
}

/** Switch meeting notes to the user's Cloudflare account, remembering the local model to go back to. */
export async function switchNotesToCloud() {
  const base = await currentConfig();
  if (base?.provider === 'builtin-ai' && base.model) {
    try {
      localStorage.setItem(LAST_LOCAL, base.model);
    } catch {
      /* per-viewer convenience only */
    }
  }
  await saveProvider('minuet-cloud', 'gemma-4-26b', base);
}

async function switchNotesToLocal() {
  const base = await currentConfig();
  let model = 'qwen3.5:2b';
  try {
    model = localStorage.getItem(LAST_LOCAL) || model;
  } catch {
    /* ignore */
  }
  await saveProvider('builtin-ai', model, base);
}

/**
 * Settings > Summary: connect the user's own free Cloudflare account so notes are written in seconds. Each person
 * uses their own account's free daily allowance; nothing goes through Minuet's servers.
 */
export function CloudNotesSettings() {
  const [status, setStatus] = useState<Status | null>(null);
  const [usingCloud, setUsingCloud] = useState(false);
  const [token, setToken] = useState('');
  const [accountId, setAccountId] = useState('');
  const [showAccount, setShowAccount] = useState(false);
  const [busy, setBusy] = useState<'connect' | 'switch' | 'disconnect' | null>(null);
  const [betterTranscript, setBetterTranscript] = useState(true);

  const refresh = async () => {
    try {
      setStatus(await invoke<Status>('cloud_notes_status'));
    } catch {
      setStatus({ connected: false, account_name: null, token_hint: null });
    }
    setUsingCloud((await currentConfig())?.provider === 'minuet-cloud');
  };

  useEffect(() => {
    void refresh();
    setBetterTranscript(cloudTranscriptEnabled());
    void cloudTranscriptSetting().then(setBetterTranscript);
  }, []);

  const connect = async () => {
    setBusy('connect');
    try {
      await invoke<Status>('cloud_notes_connect', { token, accountId: accountId.trim() || null });
      await switchNotesToCloud();
      setToken('');
      setAccountId('');
      toast.success('Cloudflare connected', { description: 'Your meeting notes are now written in the cloud, in seconds.' });
      await refresh();
    } catch (error) {
      const message = String(error);
      if (/account ID/i.test(message)) setShowAccount(true);
      toast.error("Couldn't connect Cloudflare", { description: message });
    } finally {
      setBusy(null);
    }
  };

  const switchTo = async (cloud: boolean) => {
    setBusy('switch');
    try {
      if (cloud) await switchNotesToCloud();
      else await switchNotesToLocal();
      await refresh();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  const disconnect = async () => {
    setBusy('disconnect');
    try {
      await invoke('cloud_notes_disconnect');
      if (usingCloud) await switchNotesToLocal();
      toast.success('Cloudflare disconnected', { description: 'Notes are written on this computer again.' });
      await refresh();
    } catch (error) {
      toast.error(String(error));
    } finally {
      setBusy(null);
    }
  };

  if (!status) return null;

  if (status.connected) {
    return (
      <SettingsCard
        title="Free cloud notes"
        description="Notes are written on your own Cloudflare account in seconds instead of minutes, using its free daily allowance (about 60 one-hour meetings a day). Cloudflare doesn't keep the text."
      >
        <div className="space-y-3">
          <p className="flex items-center gap-2 text-sm text-ink">
            <CheckCircle2 className="h-4 w-4 text-moss" aria-hidden="true" />
            Connected{status.account_name ? ` to ${status.account_name}` : ''} {status.token_hint ? `(key ${status.token_hint})` : ''}
          </p>
          <div className="flex flex-wrap gap-2">
            {usingCloud ? (
              <button onClick={() => void switchTo(false)} disabled={busy !== null} className={secondaryButtonClass}>
                Write notes on this computer instead
              </button>
            ) : (
              <button onClick={() => void switchTo(true)} disabled={busy !== null} className={primaryButtonClass}>
                Use Cloudflare for notes
              </button>
            )}
            <button onClick={() => void disconnect()} disabled={busy !== null} className={secondaryButtonClass}>
              {busy === 'disconnect' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              Disconnect
            </button>
          </div>
          <SettingRow
            title="Transcribe meetings on your Cloudflare account"
            description="During a call, the speech goes to your Cloudflare account and a larger model (Whisper large-v3-turbo) writes the transcript. It catches names and numbers this computer misses, and Minuet uses much less memory because no speech model is loaded here. Lines show up every few seconds. The audio isn't kept there. Up to 150 minutes a day stays inside the free allowance; past that, or offline, Minuet switches to this computer's model for the rest of the meeting."
            control={
              <Switch
                checked={betterTranscript}
                onCheckedChange={(on) => {
                  setBetterTranscript(on);
                  void setCloudTranscriptEnabled(on).catch((error) => {
                    setBetterTranscript(!on);
                    toast.error(errorMessage(error, "Couldn't save the setting."));
                  });
                }}
                aria-label="Transcribe meetings on your Cloudflare account"
              />
            }
          />
          <p className="text-xs leading-5 text-gray-500">
            Ask, recipes and agents use this account too (you can change that in Settings &gt; Privacy). Dictation polish
            stays on this computer unless you allow it in Settings &gt; Dictation. If Cloudflare is ever unavailable or
            today&apos;s allowance runs out, the work is done on this computer instead.
          </p>
        </div>
      </SettingsCard>
    );
  }

  return (
    <SettingsCard
      title="Free cloud notes"
      description="Notes in seconds instead of minutes, free. Connect your own Cloudflare account once: its free plan covers about 60 one-hour meetings a day, never bills, and doesn't keep your text."
    >
      <div className="space-y-4">
        <ol className="list-decimal space-y-2 pl-5 text-sm leading-6 text-gray-700">
          <li>
            Make a free Cloudflare account (no card needed).{' '}
            <button type="button" onClick={() => void openExternal('https://dash.cloudflare.com/sign-up')} className="inline-flex items-center gap-1 font-medium text-moss underline underline-offset-2">
              Sign up <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </li>
          <li>
            Open API Tokens, press Create Token, pick the <b className="font-semibold text-ink">Workers AI</b> template, then
            Continue to summary and Create Token.{' '}
            <button type="button" onClick={() => void openExternal('https://dash.cloudflare.com/profile/api-tokens')} className="inline-flex items-center gap-1 font-medium text-moss underline underline-offset-2">
              Open API Tokens <ExternalLink className="h-3.5 w-3.5" aria-hidden="true" />
            </button>
          </li>
          <li>Copy the token Cloudflare shows and paste it here. Minuet finds your account and runs a quick test.</li>
        </ol>
        <form
          className="space-y-2"
          onSubmit={(e) => {
            e.preventDefault();
            if (token.trim()) void connect();
          }}
        >
          <label htmlFor="cf-token" className="text-sm font-medium text-ink">Cloudflare API token</label>
          <div className="flex gap-2">
            <Input
              id="cf-token"
              type="password"
              autoComplete="off"
              spellCheck={false}
              value={token}
              onChange={(e) => setToken(e.target.value)}
              placeholder="Paste the Workers AI token"
            />
            <button type="submit" disabled={!token.trim() || busy !== null} className={primaryButtonClass}>
              {busy === 'connect' && <Loader2 className="h-4 w-4 animate-spin" aria-hidden="true" />}
              {busy === 'connect' ? 'Testing' : 'Connect'}
            </button>
          </div>
          {showAccount ? (
            <div className="space-y-1 pt-1">
              <label htmlFor="cf-account" className="text-sm font-medium text-ink">Account ID</label>
              <Input id="cf-account" autoComplete="off" spellCheck={false} value={accountId} onChange={(e) => setAccountId(e.target.value)} placeholder="32 letters and numbers" />
              <p className="text-xs text-gray-500">In the Cloudflare dashboard: Account home, then the menu next to your account name, Copy account ID.</p>
            </div>
          ) : (
            <button type="button" onClick={() => setShowAccount(true)} className="text-xs text-gray-500 underline underline-offset-2 hover:text-ink">
              Add an account ID (only if Minuet can&apos;t find it)
            </button>
          )}
        </form>
        <p className="text-xs leading-5 text-gray-500">
          The token is stored encrypted on this computer and only used for your notes and transcripts. Meeting text (and,
          with the more accurate transcript on, the recording) goes to your Cloudflare account while it is worked on and
          isn&apos;t kept there; keep notes on this computer for anything confidential or patient-related.
        </p>
      </div>
    </SettingsCard>
  );
}
