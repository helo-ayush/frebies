/**
 * The label in every file Text to Speech and Video Dubbing make: they are synthetic voices, so the file says
 * so in its metadata, as its comment and as its description. The site writes the same text into the files it
 * makes in the browser. Upscales, separated stems and transcripts are edits of the person's own media, not
 * synthetic speech: they carry no label.
 *
 * Where the text lands: MP3 in ID3v2 (COMM for the comment, TXXX "description"); WAV in the RIFF INFO list
 * (ICMT, the comment) and in a BWF `bext` chunk (its Description field; ffprobe reads that one back as the
 * comment too). Encodes add `aiLabelArgs()` to the ffmpeg command that writes the file anyway; a WAV that no
 * encode touches is remuxed with the sound copied (lib/audio/wav-utils.ts postProcessWav), never encoded
 * again, and only without a working ffmpeg are the chunks written here (`labelWavBytes`).
 */

export const AI_SPEECH_LABEL = "AI-generated speech made with frebies.in";

/** ffmpeg output options that write the label as the comment and the description of the file. */
export function aiLabelArgs(format: "mp3" | "wav"): string[] {
  return [
    "-metadata",
    `comment=${AI_SPEECH_LABEL}`,
    "-metadata",
    `description=${AI_SPEECH_LABEL}`,
    // A WAV has no description tag of its own: ffmpeg writes it to a BWF bext chunk when asked to.
    ...(format === "wav" ? ["-write_bext", "1"] : []),
  ];
}

/** A RIFF chunk: id, then its bytes (padded to an even length when written). */
function chunk(id: string, body: Buffer): Buffer {
  const head = Buffer.alloc(8);
  head.write(id, 0, "ascii");
  head.writeUInt32LE(body.length, 4);
  return Buffer.concat([head, body, body.length % 2 ? Buffer.alloc(1) : Buffer.alloc(0)]);
}

/**
 * The label written into a plain RIFF WAV without ffmpeg: a `bext` chunk whose Description is the label and a
 * LIST/INFO chunk whose ICMT is the label, in place of any of those the file had. The sound data is not
 * touched. Anything that is not a plain RIFF/WAVE file comes back unchanged.
 */
export function labelWavBytes(wav: Buffer): Buffer {
  if (wav.length < 12 || wav.toString("ascii", 0, 4) !== "RIFF" || wav.toString("ascii", 8, 12) !== "WAVE") return wav;
  const kept: Buffer[] = [];
  let offset = 12;
  let sawData = false;
  while (offset + 8 <= wav.length) {
    const id = wav.toString("ascii", offset, offset + 4);
    const size = wav.readUInt32LE(offset + 4);
    const end = Math.min(wav.length, offset + 8 + size + (size % 2));
    if (id === "data") sawData = true;
    if (id !== "bext" && !(id === "LIST" && wav.toString("ascii", offset + 8, offset + 12) === "INFO")) {
      kept.push(wav.subarray(offset, end));
    }
    offset = end;
  }
  if (!sawData) return wav;

  const text = Buffer.from(AI_SPEECH_LABEL, "ascii");
  // BWF version 1: Description 256, Originator 32, OriginatorReference 32, OriginationDate 10,
  // OriginationTime 8, TimeReference 8, Version 2, UMID 64, reserved 190.
  const bext = Buffer.alloc(602);
  text.copy(bext, 0, 0, Math.min(256, text.length));
  bext.writeUInt16LE(1, 346);
  const icmt = chunk("ICMT", Buffer.concat([text, Buffer.alloc(1)]));
  const list = chunk("LIST", Buffer.concat([Buffer.from("INFO", "ascii"), icmt]));

  // bext goes right after "fmt " (before the sound data); the INFO list at the end.
  const fmtAt = kept.findIndex((c) => c.toString("ascii", 0, 4) === "fmt ");
  const body = [...kept];
  body.splice(fmtAt >= 0 ? fmtAt + 1 : 0, 0, chunk("bext", bext));
  body.push(list);
  const riffBody = Buffer.concat([Buffer.from("WAVE", "ascii"), ...body]);
  const head = Buffer.alloc(8);
  head.write("RIFF", 0, "ascii");
  head.writeUInt32LE(riffBody.length, 4);
  return Buffer.concat([head, riffBody]);
}
