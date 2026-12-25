"use client";

/** The big figure. Each digit is a wheel that rolls to its new place, so the only sizes ever spelled out are real ones. */
export function Figure({ n, unit }: { n: string; unit: string }) {
  const chars = [...n];
  return (
    <p className="ldc-figure">
      <span className="sr-only">{n} {unit}</span>
      <span aria-hidden>
        {chars.map((ch, i) => /\d/.test(ch)
          ? <span key={chars.length - i} className="ldc-digit"><span style={{ transform: `translateY(${-10 * Number(ch)}%)` }}>{"0123456789".split("").map((d) => <i key={d}>{d}</i>)}</span></span>
          : <span key={`p${chars.length - i}`}>{ch}</span>)}
        <small>{unit}</small>
      </span>
    </p>
  );
}
