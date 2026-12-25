"use client";

import { useEffect, useState } from "react";

type Entry = { id: string; title: string };

/** The page's section links. The section being read is marked. */
export function Contents({ sections }: { sections: Entry[] }) {
  const [current, setCurrent] = useState<string | null>(null);

  useEffect(() => {
    let frame = 0;
    const measure = () => {
      frame = 0;
      const doc = document.documentElement;
      // The end of the page belongs to the last section, however short it is.
      const atEnd = window.scrollY > 0 && window.innerHeight + window.scrollY >= doc.scrollHeight - 4;
      const read = atEnd
        ? sections
        : sections.filter(({ id }) => (document.getElementById(id)?.getBoundingClientRect().top ?? Infinity) < 140);
      setCurrent((read[read.length - 1] ?? sections[0])?.id ?? null);
    };
    const onScroll = () => {
      frame ||= window.requestAnimationFrame(measure);
    };
    measure();
    window.addEventListener("scroll", onScroll, { passive: true });
    window.addEventListener("resize", onScroll);
    return () => {
      window.cancelAnimationFrame(frame);
      window.removeEventListener("scroll", onScroll);
      window.removeEventListener("resize", onScroll);
    };
  }, [sections]);

  return (
    <ul className="lg-links">
      {sections.map((section) => (
        <li key={section.id}>
          <a href={`#${section.id}`} aria-current={section.id === current ? "location" : undefined}>
            {section.title}
          </a>
        </li>
      ))}
    </ul>
  );
}
