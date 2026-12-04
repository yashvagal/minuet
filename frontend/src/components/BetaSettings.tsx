"use client"

import { Switch } from "./ui/switch"
import { SettingRow, SettingsCard, SettingsPanel } from './settings/SettingsUI';
import { useConfig } from "@/contexts/ConfigContext"
import {
  BetaFeatureKey,
  BETA_FEATURE_NAMES,
  BETA_FEATURE_DESCRIPTIONS
} from "@/types/betaFeatures"

export function BetaSettings() {
  const { betaFeatures, toggleBetaFeature } = useConfig();

  // Define feature order for display (allows custom ordering)
  const featureOrder: BetaFeatureKey[] = ['importAndRetranscribe'];

  return (
    <SettingsPanel
      title="Beta"
      description="Features still being tested. Turning one off only hides it; your meetings stay as they are."
    >
      <SettingsCard>
        {featureOrder.map((featureKey) => (
          <SettingRow
            key={featureKey}
            title={
              <span className="inline-flex items-center gap-2">
                {BETA_FEATURE_NAMES[featureKey]}
                <span className="rounded-full bg-honey-soft px-2 py-0.5 text-[11px] font-semibold uppercase tracking-wide text-ink">Beta</span>
              </span>
            }
            description={BETA_FEATURE_DESCRIPTIONS[featureKey]}
            control={
              <Switch
                checked={betaFeatures[featureKey]}
                onCheckedChange={(checked) => toggleBetaFeature(featureKey, checked)}
                aria-label={BETA_FEATURE_NAMES[featureKey]}
              />
            }
          />
        ))}
      </SettingsCard>
    </SettingsPanel>
  );
}
