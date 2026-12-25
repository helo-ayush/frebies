"use client";

import { useCalmSliders } from "./scroll";
import { JobProvider, Menu } from "./shared";
import { Hero } from "./sections/hero";
import { FitALimit, Images, TryIt } from "./sections/images";
import { Line } from "./sections/line";
import { PagesCards, PagesScene } from "./sections/pages";
import { SoundCards, SoundScene } from "./sections/sound";
import { Voices } from "./sections/voices";
import { AllTools, Safe } from "./sections/safe";
import { About, Pricing, Questions } from "./sections/words";
import { Closing, Footer } from "./sections/end";

export function Home() {
  useCalmSliders();
  return (
    <JobProvider>
      <div className="ld">
        <Menu />
        <main>
          <Hero />
          <About />
          <TryIt />
          <PagesScene />
          <PagesCards />
          <Line />
          <Images />
          <SoundScene />
          <SoundCards />
          <Voices />
          <FitALimit />
          <Safe />
          <AllTools />
          <Pricing />
          <Questions />
          <Closing />
        </main>
        <Footer />
      </div>
    </JobProvider>
  );
}
