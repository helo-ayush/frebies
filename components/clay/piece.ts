/** What every clay object in the app is: a small sculpture that can do its tool's job, from 0 (not started) to 1 (done). */
import type * as THREE from "three";
import type { Tint } from "./kit";

export interface PieceFeel {
  /** The cursor on a plane through the object, in metres from its middle. */
  px: number; py: number;
  /** 0 when the cursor is far away, 1 when it touches the object. */
  near: number;
  /** How much of the job should be done now: hovering a card asks for 1, a running tool asks for its real progress. */
  job: number;
  /** 1 while a file is held over the page: open up to take it. */
  open: number;
  /** The object is being pressed. */
  held: boolean;
  /** Seconds since the start, for small slow idle movement. Do not use it when `calm`. */
  time: number;
  /** The visitor asked for less motion. */
  calm: boolean;
}

export interface Piece {
  /** Stands on y = 0, centred on x and z, looking towards +z. */
  root: THREE.Group;
  tint: Tint;
  /** Width, height and depth in metres of the object at rest. */
  size: THREE.Vector3;
  /** Metres the camera must keep in view, with room for the movement of the job. */
  tall: number; across: number;
  /** Resting turn around y, in radians. */
  yaw: number;
  /** Move all springs one small step towards what `f` asks for. */
  step(dt: number, f: PieceFeel): void;
  /** Jump to the end of every movement (first picture, stills, less motion). */
  settle(): void;
  /** True while anything still moves. */
  busy(): boolean;
  /** A press at that point: squash, flick, ring. */
  press?(x: number, y: number): void;
  release?(): void;
}

export type MakePiece = () => Piece;
