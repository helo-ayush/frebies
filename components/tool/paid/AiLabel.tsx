import { Sparkles } from "lucide-react";
import { AI_SPEECH_LABEL } from "./ai-label";

/**
 * A small "AI-generated" tag for speech the AI tools made (Text to Speech and Video Dubbing results), next to
 * their players and in their history rows. The files themselves carry the same note in their details.
 */
export function AiLabel({ className = "" }: { className?: string }) {
  return (
    <span
      title={`${AI_SPEECH_LABEL}. The file says so in its details too.`}
      data-slot="ai-label"
      className={`inline-flex h-6 shrink-0 items-center gap-1.5 border border-line-strong px-2 text-[12px] font-medium text-muted ${className}`}
    >
      <Sparkles size={11} className="shrink-0 opacity-80" aria-hidden />
      <span>AI-generated</span>
    </span>
  );
}
