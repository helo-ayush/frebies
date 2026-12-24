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
      className={`inline-flex h-6 shrink-0 items-center whitespace-nowrap rounded-full bg-hover px-2.5 text-[12px] font-medium text-muted ${className}`}
    >
      AI-generated
    </span>
  );
}
