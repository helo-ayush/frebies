export type StudioImage = {
  id: string;
  file: File;
  preview: string;
  /**
   * A small copy for thumbnail strips, when the studio asks for one: undefined
   * while it is being made, null when there is none (show `preview` instead).
   */
  thumb?: string | null;
  width?: number;
  height?: number;
};
