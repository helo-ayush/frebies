import {
  AudioLines,
  Captions,
  Combine,
  Crop,
  Eraser,
  FileAudio2,
  FileImage,
  FilePenLine,
  Images,
  Sparkles,
  Languages,
  LayoutGrid,
  MicVocal,
  Repeat2,
  ScanText,
  Scissors,
  Shrink,
  SquareSplitHorizontal,
  WandSparkles,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  "/image/convert": Repeat2,
  "/image/compress": Shrink,
  "/image/resize": Crop,
  "/image/to-pdf": Images,
  "/image/upscaler": Sparkles,
  "/image/remove-background": Eraser,
  "/document/edit-pdf": FilePenLine,
  "/document/merge-pdf": Combine,
  "/document/split-pdf": SquareSplitHorizontal,
  "/document/pdf-to-jpg": FileImage,
  "/document/ocr": ScanText,
  "/document/ai-editor": WandSparkles,
  "/audio/convert": FileAudio2,
  "/audio/trim": Scissors,
  "/audio/text-to-speech": AudioLines,
  "/audio/speech-to-text": Captions,
  "/audio/vocal-remover": MicVocal,
  "/video/dubbing": Languages,
};

/** A tool's icon inside the app. (The landing page draws its own, components/icons/NavGlyph.tsx.) */
export function AppIcon({ path, size = 18, className = "" }: { path: string; size?: number; className?: string }) {
  const Icon = ICONS[path] ?? LayoutGrid;
  return <Icon size={size} strokeWidth={1.9} className={className} aria-hidden />;
}

/** The icon on a small tile in its family's colour: images blue, documents coral, audio violet, video green. */
export function AppIconTile({ path, className = "h-10 w-10 rounded-lg", size = 19 }: { path: string; className?: string; size?: number }) {
  return (
    <span data-tint={path.split("/")[1]} className={`app-tint grid shrink-0 place-items-center ${className}`}>
      <AppIcon path={path} size={size} />
    </span>
  );
}
