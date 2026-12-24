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
  Expand,
  Languages,
  LayoutGrid,
  MicVocal,
  Repeat2,
  ScanText,
  Scissors,
  Shrink,
  SquareSplitHorizontal,
  MessageSquareText,
  type LucideIcon,
} from "lucide-react";

const ICONS: Record<string, LucideIcon> = {
  "/image/convert": Repeat2,
  "/image/compress": Shrink,
  "/image/resize": Crop,
  "/image/to-pdf": Images,
  "/image/upscaler": Expand,
  "/image/remove-background": Eraser,
  "/document/edit-pdf": FilePenLine,
  "/document/merge-pdf": Combine,
  "/document/split-pdf": SquareSplitHorizontal,
  "/document/pdf-to-jpg": FileImage,
  "/document/ocr": ScanText,
  "/document/ai-editor": MessageSquareText,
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

/** The icon in a fixed box, so names in a list line up. Plain on purpose: no coloured tile behind it. */
export function AppIconTile({ path, className = "h-10 w-10", size = 19 }: { path: string; className?: string; size?: number }) {
  return (
    <span className={`grid shrink-0 place-items-center text-ink ${className}`}>
      <AppIcon path={path} size={size} />
    </span>
  );
}
