"use client";

import { Images as Cards } from "../objects";
import { Images as Fit, Stage as Bench } from "../bench";
import { Opening } from "../shared";

/** The working tool, right on the page. */
export function TryIt() {
  return (
    <section id="try" className="ld-wrap ld-gap">
      <Opening title={<>Go on, try one{" "}<br />right here.</>} text="Nothing to install and nothing to upload. Slide the knob, or put your own picture on the stand." />
      <div className="mt-[clamp(26px,3.4vw,44px)]"><Bench /></div>
    </section>
  );
}
export function Images() { return <Cards />; }
export function FitALimit() { return <Fit />; }
