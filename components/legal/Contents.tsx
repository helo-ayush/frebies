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
    <ul className="space-y-px">
      {sections.map((section) => {
        const on = section.id === current;
        return (
          <li key={section.id}>
            <a
              href={`#${section.id}`}
              aria-current={on ? "location" : undefined}
              className={`flex min-h-10 items-center rounded-md px-2.5 py-1.5 text-[13.5px] leading-[1.35] transition-colors xl:min-h-8 ${
                on ? "bg-active font-medium text-ink" : "text-muted hover:bg-hover hover:text-ink"
              }`}
            >
              {section.title}
            </a>
          </li>
        );
      })}
    </ul>
  );
}
