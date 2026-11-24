'use client';

import React, { useState } from 'react';
import { Plus, Trash2 } from 'lucide-react';
import { toast } from 'sonner';
import { AskPanel } from '@/components/workspace/AskPanel';
import { PageShell } from '@/components/workspace/PageShell';
import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog';
import { Input } from '@/components/ui/input';
import { Textarea } from '@/components/ui/textarea';
import { BUILT_IN_RECIPES, STAGE_LABELS, slugify } from '@/lib/workspace/recipes';
import { updateWorkspace, useWorkspace } from '@/lib/workspace/store';
import type { RecipeStage } from '@/lib/workspace/types';

export default function AskPage() {
  const [custom] = useWorkspace('customRecipes');
  const [folders] = useWorkspace('folders');
  const [scopeId, setScopeId] = useState('all');
  const [creating, setCreating] = useState(false);
  const [name, setName] = useState('');
  const [stage, setStage] = useState<RecipeStage>('after');
  const [prompt, setPrompt] = useState('');

  const saveRecipe = async () => {
    const slug = slugify(name);
    if (BUILT_IN_RECIPES.some((r) => r.slug === slug) || custom.some((r) => r.slug === slug)) {
      toast.error('A recipe with that name already exists');
      return;
    }
    await updateWorkspace('customRecipes', (list) => [...list, { slug, name: name.trim(), stage, description: prompt.trim().slice(0, 80), prompt: prompt.trim(), custom: true }]);
    setCreating(false);
    setName('');
    setPrompt('');
    toast.success(`Saved. Type /${slug} to run it.`);
  };

  const scope = scopeId === 'all' ? ({ kind: 'all' } as const) : ({ kind: 'folder', folderId: scopeId } as const);

  return (
    <PageShell
      title="Ask Minuet"
      description="Questions across all your meetings. Type / for recipes: saved prompts for before, during and after a meeting."
      actions={
        <button onClick={() => setCreating(true)} className="inline-flex items-center gap-1.5 rounded-md border border-gray-200 bg-white px-3 py-1.5 text-xs text-gray-700 hover:border-gray-300">
          <Plus className="h-3.5 w-3.5" /> New recipe
        </button>
      }
    >
      {folders.length > 0 && (
        <div className="mb-4 flex flex-wrap gap-2">
          {[{ id: 'all', name: 'All meetings' }, ...folders].map((option) => (
            <button
              key={option.id}
              onClick={() => setScopeId(option.id)}
              className={`rounded-full px-3 py-1 text-xs ${scopeId === option.id ? 'bg-gray-900 text-white' : 'border border-gray-200 bg-white text-gray-700 hover:border-gray-300'}`}
            >
              {option.name}
            </button>
          ))}
        </div>
      )}
      <div className="h-[calc(100vh-14rem)] rounded-xl border border-gray-200 bg-white p-4">
        <AskPanel key={scopeId} scope={scope} />
      </div>

      {custom.length > 0 && (
        <div className="mt-6">
          <h2 className="mb-2 text-sm font-semibold text-gray-900">Your recipes</h2>
          <ul className="divide-y divide-gray-100 rounded-lg border border-gray-200 bg-white">
            {custom.map((recipe) => (
              <li key={recipe.slug} className="flex items-center gap-3 px-4 py-2.5">
                <span className="font-mono text-sm text-gray-900">/{recipe.slug}</span>
                <span className="flex-1 truncate text-xs text-gray-500">{STAGE_LABELS[recipe.stage]}</span>
                <button onClick={() => updateWorkspace('customRecipes', (list) => list.filter((r) => r.slug !== recipe.slug))} className="rounded p-1 text-gray-400 hover:text-gray-700" aria-label={`Delete ${recipe.name}`}>
                  <Trash2 className="h-4 w-4" />
                </button>
              </li>
            ))}
          </ul>
        </div>
      )}

      <Dialog open={creating} onOpenChange={setCreating}>
        <DialogContent className="sm:max-w-lg">
          <DialogTitle>New recipe</DialogTitle>
          <div className="space-y-3">
            <Input value={name} onChange={(e) => setName(e.target.value)} placeholder="Name, e.g. Investor update" aria-label="Recipe name" />
            <select value={stage} onChange={(e) => setStage(e.target.value as RecipeStage)} className="w-full rounded-md border border-gray-200 bg-white px-3 py-2 text-sm" aria-label="When to use it">
              {(Object.keys(STAGE_LABELS) as RecipeStage[]).map((s) => (
                <option key={s} value={s}>
                  {STAGE_LABELS[s]}
                </option>
              ))}
            </select>
            <Textarea value={prompt} onChange={(e) => setPrompt(e.target.value)} rows={6} placeholder="What should Minuet do? e.g. Write a 5-bullet investor update from these meetings: wins, metrics mentioned, asks." aria-label="Recipe prompt" />
            <button onClick={saveRecipe} disabled={!name.trim() || prompt.trim().length < 10} className="w-full rounded-md bg-gray-900 px-3 py-2 text-sm font-medium text-white hover:bg-gray-800 disabled:opacity-40">
              Save recipe
            </button>
          </div>
        </DialogContent>
      </Dialog>
    </PageShell>
  );
}
