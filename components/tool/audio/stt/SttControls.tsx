"use client";

import { Segmented } from "@/components/tool/kit";
import { RailPick } from "@/components/tool/studio/RailControls";
import { RailSection } from "@/components/tool/studio/RailSection";
import { RailSwitch } from "@/components/tool/studio/RailSwitch";
import { STT_FORMATS, STT_LANGUAGES, STT_MODELS, type SttSettings } from "./model";

export function SttControls({
  settings,
  onPatch,
}: {
  settings: SttSettings;
  onPatch: (patch: Partial<SttSettings>) => void;
}) {
  const subtitles = settings.format !== "txt";

  return (
    <div>
      <RailSection title="Save as" aside={STT_FORMATS.find((entry) => entry.value === settings.format)?.hint}>
        <Segmented
          label="Output format"
          value={settings.format}
          options={STT_FORMATS.map((format) => ({ value: format.value, label: format.label }))}
          onChange={(format) => onPatch({ format, timestamps: format === "txt" ? settings.timestamps : true })}
        />
      </RailSection>

      <RailSection title="Spoken language">
        <RailPick
          label="Spoken language"
          columns={2}
          options={STT_LANGUAGES}
          value={settings.language}
          onChange={(language) => onPatch({ language })}
          className="[&>:first-child]:col-span-2"
        />
      </RailSection>

      <RailSection title="Accuracy" aside={STT_MODELS.find((entry) => entry.value === settings.model)?.hint}>
        <Segmented
          label="Accuracy"
          options={STT_MODELS.map((entry) => ({ value: entry.value, label: entry.label }))}
          value={settings.model}
          onChange={(model) => onPatch({ model })}
        />
      </RailSection>

      <RailSection title="In the transcript">
        <div className="space-y-4">
          <RailSwitch label="Who is speaking" checked={settings.speakers} onChange={(speakers) => onPatch({ speakers })} />
          <RailSwitch label="Punctuation" checked={settings.punctuation} onChange={(punctuation) => onPatch({ punctuation })} />
          <RailSwitch
            label={subtitles ? `Times (always in ${settings.format.toUpperCase()})` : "Times"}
            checked={subtitles ? true : settings.timestamps}
            disabled={subtitles}
            onChange={(timestamps) => onPatch({ timestamps })}
          />
        </div>
      </RailSection>
    </div>
  );
}
