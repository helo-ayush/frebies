import { freeCount, liveCount } from "../shared";

export function FewWords() {
  return (
    <section className="ld-wrap ld-few" aria-label="Where your files go">
      <p>The free ones run right in your browser, so your files never leave your device.</p>
      <p>That is {freeCount} of the {liveCount} tools, and they need no account.</p>
    </section>
  );
}
