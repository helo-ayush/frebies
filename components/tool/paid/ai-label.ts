/**
 * The words that mark speech made by the AI tools (Text to Speech, Video Dubbing). The media worker writes them
 * into the files it makes, and the browser writes them into the files it makes from a dub (the video with the dub
 * in it): the metadata "comment" and "description".
 */
export const AI_SPEECH_LABEL = "AI-generated speech made with frebies.in";

/** ffmpeg arguments that write AI_SPEECH_LABEL into the output file's metadata (comment and description). */
export function aiLabelFfmpegArgs(): string[] {
  return ["-metadata", `comment=${AI_SPEECH_LABEL}`, "-metadata", `description=${AI_SPEECH_LABEL}`];
}
