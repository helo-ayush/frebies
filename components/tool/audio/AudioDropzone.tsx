"use client";

import type { DragEvent, ReactNode } from "react";
import { Dropzone } from "@/components/tool/kit/Dropzone";

/** The empty page of the free sound tools. A file it cannot take is answered right there, in the room. */
export function AudioDropzone({
  note = "Your audio stays on this device.",
  problem,
  title,
  description,
  ...props
}: {
  /** Why the last file was not taken. */
  problem?: string | null;
  title: string;
  description: string;
  buttonLabel: string;
  limits: string;
  note?: string;
  onChoose: () => void;
  dragging: boolean;
  onDragOver: (event: DragEvent<HTMLDivElement>) => void;
  onDragLeave: (event: DragEvent<HTMLDivElement>) => void;
  onDrop: (event: DragEvent<HTMLDivElement>) => void;
  chips?: ReactNode;
}) {
  return (
    <>
      {problem ? (
        <p role="alert" className="sr-only">
          {problem}
        </p>
      ) : null}
      <Dropzone note={note} title={problem ? "Not that one." : title} description={problem ?? description} {...props} />
    </>
  );
}
