/**
 * Whether a PDF says it is encrypted: its trailer (at the end of the file, read on its own) names an
 * /Encrypt dictionary. pdf-lib cannot read some encrypted files at all and only calls them damaged; this
 * turns that into the plain "remove the password" message.
 */
export async function looksLocked(file: Blob): Promise<boolean> {
  try {
    const tail = await file.slice(Math.max(0, file.size - 1024 * 1024)).arrayBuffer();
    return /\/Encrypt\s*(\d+\s+\d+\s+R|<<)/.test(new TextDecoder("latin1").decode(tail));
  } catch {
    return false;
  }
}
