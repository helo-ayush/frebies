import type { ReactNode } from "react";

/**
 * A small scene of what each tool does, for the dashboard's cards. Greys from the theme, one accent on the
 * part the tool changes, and the same picture (public/app/dunes.webp) going through every image job. Parts
 * with a hover class move when the card (class "group") is pointed at; the whole scene leans towards the
 * cursor (--px, --py from components/shell/PointerLight.tsx).
 */

const HOT = "rgb(var(--c-accent))";
const SHEET = "rgb(var(--c-raised))";
const EDGE = "rgb(var(--c-line-strong))";
const TEXT = "rgb(var(--c-faint) / 0.42)";
const INK = "rgb(var(--c-ink))";
const PHOTO = "/app/dunes.webp";

const MOVE = "transition-transform duration-500 ease-[cubic-bezier(0.22,1,0.36,1)] motion-reduce:transition-none";
const BOX = "[transform-box:fill-box]";

function Lines({ x, y, w, n, gap = 11, hot = -1 }: { x: number; y: number; w: number; n: number; gap?: number; hot?: number }) {
  return (
    <>
      {Array.from({ length: n }, (_, i) => (
        <rect key={i} x={x} y={y + i * gap} width={w * [1, 0.82, 0.94, 0.6, 0.88, 0.7][i % 6]} height={3.6} rx={1.8} fill={i === hot ? HOT : TEXT} />
      ))}
    </>
  );
}

function Sheet({ x, y, w = 60, h = 80, n = 5, hot, children }: { x: number; y: number; w?: number; h?: number; n?: number; hot?: number; children?: ReactNode }) {
  return (
    <g>
      <rect x={x} y={y} width={w} height={h} rx={5} fill={SHEET} stroke={EDGE} />
      <Lines x={x + 9} y={y + 12} w={w - 18} n={n} hot={hot} />
      {children}
    </g>
  );
}

/** The picture, cropped to a rounded frame. `id` must be different for every one on the page. */
function Photo({ id, x, y, w, h, src = PHOTO, rx = 7 }: { id: string; x: number; y: number; w: number; h: number; src?: string; rx?: number }) {
  return (
    <g>
      <clipPath id={`art-${id}`}>
        <rect x={x} y={y} width={w} height={h} rx={rx} />
      </clipPath>
      <image
        href={src}
        x={x}
        y={y}
        width={w}
        height={h}
        preserveAspectRatio="xMidYMid slice"
        clipPath={`url(#art-${id})`}
        style={src === PHOTO ? undefined : { imageRendering: "pixelated" }}
      />
      <rect x={x} y={y} width={w} height={h} rx={rx} fill="none" stroke="rgb(0 0 0 / 0.14)" />
    </g>
  );
}

function Tag({ x, y, children, on = false, w }: { x: number; y: number; children: string; on?: boolean; w?: number }) {
  const width = w ?? children.length * 6.6 + 14;
  return (
    <g>
      <rect x={x - width / 2} y={y} width={width} height={19} rx={6} fill={on ? INK : SHEET} stroke={on ? "none" : EDGE} />
      <text x={x} y={y + 13.2} textAnchor="middle" fontSize={10.5} fontWeight={600} fill={on ? SHEET : INK}>
        {children}
      </text>
    </g>
  );
}

function Arrow({ x, y }: { x: number; y: number }) {
  return (
    <g className={`${MOVE} group-hover:translate-x-1.5`}>
      <path d={`M${x - 8} ${y}h16m-6-6 6 6-6 6`} fill="none" stroke={INK} strokeWidth={1.9} strokeLinecap="round" strokeLinejoin="round" />
    </g>
  );
}

/** Rounded bars of a made-up sound, the same every time. */
function Wave({ x, y, w, h, n, seed = 1, from = 2, to = 3, dim = false }: { x: number; y: number; w: number; h: number; n: number; seed?: number; from?: number; to?: number; dim?: boolean }) {
  const step = w / n;
  return (
    <>
      {Array.from({ length: n }, (_, i) => {
        const at = (i + 0.5) / n;
        const size = Math.max(3, Math.round(h * (0.16 + 0.84 * Math.abs(Math.sin(i * 0.9 * seed + seed) * Math.cos(i * 0.31 + seed)))));
        const hot = at >= from && at <= to;
        return (
          <rect
            key={i}
            x={(x + i * step).toFixed(2)}
            y={y + (h - size) / 2}
            width={3}
            height={size}
            rx={1.5}
            fill={hot ? HOT : dim ? TEXT : INK}
            opacity={hot || dim ? 1 : 0.8}
            className={`${BOX} app-wave origin-center`}
            style={{ animationDelay: `${(i % 7) * -90}ms` }}
          />
        );
      })}
    </>
  );
}

const ART: Record<string, ReactNode> = {
  "/image/convert": (
    <>
      <g className={`${MOVE} group-hover:-translate-x-1.5`}>
        <Photo id="cv1" x={44} y={26} w={82} h={58} />
        <Tag x={85} y={92}>JPG</Tag>
      </g>
      <Arrow x={150} y={56} />
      <g className={`${MOVE} group-hover:translate-x-1.5`}>
        <Photo id="cv2" x={174} y={26} w={82} h={58} />
        <Tag x={215} y={92} on>WebP</Tag>
      </g>
    </>
  ),
  "/image/compress": (
    <>
      <Photo id="cp" x={46} y={30} w={76} h={74} />
      <text x={142} y={48} fontSize={11.5} fontWeight={500} fill="rgb(var(--c-faint))" textDecoration="line-through">4.2 MB</text>
      <text x={141} y={72} fontSize={22} fontWeight={680} letterSpacing={-0.9} fill={INK}>98 KB</text>
      <rect x={142} y={88} width={112} height={6} rx={3} fill={TEXT} opacity={0.6} />
      <rect x={142} y={88} width={112} height={6} rx={3} fill={HOT} className={`${MOVE} ${BOX} origin-left scale-x-[0.55] group-hover:scale-x-[0.08]`} />
    </>
  ),
  "/image/resize": (
    <>
      <g opacity={0.38}><Photo id="rs1" x={74} y={14} w={152} h={104} /></g>
      <g className={`${MOVE} ${BOX} origin-center group-hover:scale-[0.86]`}>
        <Photo id="rs2" x={104} y={30} w={96} h={72} rx={0} />
        <path d="M136 30v72M168 30v72M104 54h96M104 78h96" stroke="#fff" strokeOpacity={0.45} strokeWidth={0.8} />
        <path d="M104 44V30h14M186 30h14v14M200 88v14h-14M118 102h-14V88" fill="none" stroke="#fff" strokeWidth={3.4} />
      </g>
    </>
  ),
  "/image/to-pdf": (
    <>
      <g className={`${MOVE} group-hover:translate-x-2`}>
        <g transform="rotate(-8 88 62)"><Photo id="tp1" x={48} y={34} w={76} h={52} /></g>
        <g transform="rotate(5 108 76)"><Photo id="tp2" x={70} y={52} w={76} h={52} /></g>
      </g>
      <Arrow x={172} y={66} />
      <Sheet x={196} y={18} w={70} h={96} n={0}>
        <Photo id="tp3" x={204} y={26} w={54} h={36} rx={2} />
        <Photo id="tp4" x={204} y={68} w={54} h={36} rx={2} />
      </Sheet>
    </>
  ),
  "/image/upscaler": (
    <>
      <Photo id="up1" x={62} y={16} w={176} h={100} rx={9} />
      <clipPath id="art-up-half"><rect x={62} y={16} width={88} height={100} className={`${MOVE} group-hover:-translate-x-8`} /></clipPath>
      <g clipPath="url(#art-up-half)"><Photo id="up2" x={62} y={16} w={176} h={100} rx={9} src="/app/dunes-small.png" /></g>
      <g className={`${MOVE} group-hover:-translate-x-8`}>
        <path d="M150 16v100" stroke="#fff" strokeWidth={1.8} />
        <circle cx={150} cy={66} r={10} fill="#fff" />
        <path d="M147.4 62.6 144 66l3.4 3.4M152.6 62.6 156 66l-3.4 3.4" fill="none" stroke="#1b1b1e" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" />
      </g>
    </>
  ),
  "/image/remove-background": (
    <>
      <rect x={82} y={16} width={136} height={100} rx={8} fill={SHEET} stroke={EDGE} />
      {Array.from({ length: 70 }, (_, i) => {
        const col = i % 10;
        const row = Math.floor(i / 10);
        return (col + row) % 2 ? null : <rect key={i} x={84 + col * 13.2} y={18 + row * 13.7} width={13.2} height={13.7} fill={TEXT} opacity={0.32} />;
      })}
      <g className={`${MOVE} group-hover:-translate-y-1.5`}>
        <path d="M128 104V66c0-7 5-9 7-14l2-22h26l2 22c2 5 7 7 7 14v38a5 5 0 0 1-5 5h-34a5 5 0 0 1-5-5z" fill={HOT} />
        <rect x={136} y={24} width={28} height={9} rx={2.5} fill={INK} />
        <rect x={128} y={72} width={44} height={22} fill="#fff" opacity={0.92} />
        <path d="M135 80h30M135 86.5h18" stroke="#1b1b1e" strokeWidth={2.4} strokeLinecap="round" opacity={0.7} />
      </g>
    </>
  ),
  "/document/edit-pdf": (
    <>
      <Sheet x={88} y={16} w={124} h={130} n={0}>
        <text x={102} y={38} fontSize={12.5} fontWeight={680} letterSpacing={-0.3} fill={INK}>Invoice 0142</text>
        <Lines x={102} y={48} w={96} n={2} gap={9} />
        <rect x={97} y={67} width={84} height={19} rx={3} fill="none" stroke={HOT} strokeWidth={1.4} />
        <text x={103} y={80.5} fontSize={11} fontWeight={600} fill={INK}>₹ 24,500</text>
        <rect x={153} y={70.5} width={1.6} height={12} fill={HOT} className="app-caret" />
        <Lines x={102} y={96} w={96} n={3} gap={9} />
      </Sheet>
      <g className={`${MOVE} group-hover:-translate-y-1`}>
        <rect x={172} y={44} width={70} height={22} rx={7} fill={INK} />
        <text x={184} y={59} fontSize={11} fontWeight={750} textAnchor="middle" fill={SHEET}>B</text>
        <text x={199} y={59} fontSize={11} fontStyle="italic" fontWeight={600} textAnchor="middle" fill={SHEET}>I</text>
        <text x={214} y={59} fontSize={11} fontWeight={500} textAnchor="middle" fill={SHEET} textDecoration="underline">U</text>
        <circle cx={229.5} cy={55} r={3.8} fill={HOT} />
      </g>
    </>
  ),
  "/document/merge-pdf": (
    <>
      <g className={`${MOVE} group-hover:translate-x-2 group-hover:translate-y-2`}><Sheet x={50} y={12} w={54} h={68} n={4} /></g>
      <g className={`${MOVE} group-hover:translate-x-2 group-hover:-translate-y-2`}><Sheet x={74} y={52} w={54} h={68} n={4} hot={0} /></g>
      <Arrow x={156} y={66} />
      <Sheet x={184} y={24} w={66} h={86} n={0} />
      <Sheet x={190} y={18} w={66} h={86} n={6} hot={3} />
    </>
  ),
  "/document/split-pdf": (
    <>
      <g className={`${MOVE} group-hover:-translate-x-2.5 group-hover:-rotate-2 ${BOX} origin-bottom-left`}><Sheet x={76} y={20} w={64} h={92} n={6} /></g>
      <path d="M150 10v112" stroke={HOT} strokeWidth={1.7} strokeDasharray="4 5" strokeLinecap="round" />
      <g className={`${MOVE} group-hover:translate-x-2.5 group-hover:rotate-2 ${BOX} origin-bottom-right`}><Sheet x={160} y={20} w={64} h={92} n={6} /></g>
    </>
  ),
  "/document/pdf-to-jpg": (
    <>
      <Sheet x={48} y={18} w={70} h={96} n={0}>
        <Photo id="pj1" x={56} y={26} w={54} h={34} rx={2} />
        <Lines x={56} y={70} w={54} n={4} gap={9.5} />
      </Sheet>
      <Arrow x={150} y={66} />
      <g className={`${MOVE} group-hover:-translate-y-1 group-hover:translate-x-1`}><Photo id="pj2" x={182} y={24} w={82} h={56} /></g>
      <Tag x={223} y={90} on>JPG</Tag>
    </>
  ),
  "/document/ocr": (
    <>
      <g transform="rotate(-2.5 150 66)">
        <rect x={86} y={20} width={128} height={92} rx={3} fill={SHEET} stroke={EDGE} />
        <Lines x={100} y={34} w={100} n={6} gap={12.5} />
      </g>
      <g className={`${MOVE} !duration-700 group-hover:translate-y-10`}>
        <rect x={76} y={28} width={148} height={22} fill={HOT} opacity={0.13} />
        <path d="M76 50h148" stroke={HOT} strokeWidth={1.8} strokeLinecap="round" />
      </g>
    </>
  ),
  "/document/ai-editor": (
    <>
      <Sheet x={64} y={14} w={88} h={124} n={0}>
        <Lines x={76} y={28} w={64} n={8} gap={11} hot={2} />
      </Sheet>
      <g className={`${MOVE} group-hover:-translate-x-2`}>
        <rect x={134} y={50} width={102} height={30} rx={9} fill={INK} />
        <text x={146} y={69} fontSize={11} fontWeight={500} fill={SHEET}>Make it shorter</text>
      </g>
    </>
  ),
  "/audio/convert": (
    <>
      <g className={`${MOVE} group-hover:-translate-x-1.5`}>
        <Wave x={42} y={28} w={86} h={52} n={15} dim />
        <Tag x={85} y={92}>WAV</Tag>
      </g>
      <Arrow x={150} y={54} />
      <g className={`${MOVE} group-hover:translate-x-1.5`}>
        <Wave x={173} y={28} w={86} h={52} n={15} from={0} to={1} />
        <Tag x={215} y={92} on>MP3</Tag>
      </g>
    </>
  ),
  "/audio/trim": (
    <>
      <Wave x={34} y={30} w={234} h={72} n={39} seed={1.35} from={0.28} to={0.74} dim />
      <g className={`${MOVE} group-hover:translate-x-2.5`}><rect x={95} y={22} width={6} height={88} rx={3} fill={INK} /></g>
      <g className={`${MOVE} group-hover:-translate-x-2.5`}><rect x={204} y={22} width={6} height={88} rx={3} fill={INK} /></g>
    </>
  ),
  "/audio/text-to-speech": (
    <>
      <text x={40} y={60} fontSize={15} fontWeight={600} letterSpacing={-0.4} fill={INK}>“Good morning,</text>
      <text x={46} y={80} fontSize={15} fontWeight={600} letterSpacing={-0.4} fill={INK}>everyone.”</text>
      <Wave x={166} y={30} w={96} h={72} n={17} seed={1.7} from={0} to={0.5} dim />
    </>
  ),
  "/audio/speech-to-text": (
    <>
      <Wave x={38} y={30} w={90} h={72} n={16} seed={2.1} from={0} to={1} />
      <Arrow x={150} y={66} />
      {[["0:01", 58, 44], ["0:06", 66, 30], ["0:12", 50, 56]].map(([time, a, b], i) => (
        <g key={time as string}>
          <text x={174} y={35 + i * 32} fontSize={10} fontWeight={600} fill={i === 1 ? HOT : "rgb(var(--c-faint))"}>{time}</text>
          <rect x={202} y={29 + i * 32} width={a as number} height={3.6} rx={1.8} fill={TEXT} />
          <rect x={202} y={38 + i * 32} width={b as number} height={3.6} rx={1.8} fill={TEXT} />
        </g>
      ))}
    </>
  ),
  "/audio/vocal-remover": (
    <>
      <g className={`${MOVE} group-hover:-translate-y-2`}>
        <text x={38} y={45} fontSize={11} fontWeight={600} fill={INK}>Vocals</text>
        <Wave x={92} y={20} w={174} h={42} n={29} seed={1.6} from={0} to={1} />
      </g>
      <g className={`${MOVE} group-hover:translate-y-2`}>
        <text x={38} y={95} fontSize={11} fontWeight={600} fill="rgb(var(--c-faint))">Music</text>
        <Wave x={92} y={70} w={174} h={42} n={29} seed={2.4} dim />
      </g>
    </>
  ),
  "/video/dubbing": (
    <>
      <Photo id="db" x={62} y={12} w={176} h={96} rx={9} />
      <circle cx={150} cy={56} r={16} fill="#fff" />
      <path d="M145.8 48.8l11.5 7.2-11.5 7.2z" fill="#1b1b1e" stroke="#1b1b1e" strokeWidth={1.4} strokeLinejoin="round" />
      <rect x={74} y={96} width={152} height={3} rx={1.5} fill="#fff" opacity={0.4} />
      <rect x={74} y={96} width={152} height={3} rx={1.5} fill="#fff" className={`${MOVE} !duration-1000 ${BOX} origin-left scale-x-[0.3] group-hover:scale-x-[0.8]`} />
      <g className={`${MOVE} group-hover:-translate-y-1.5`}>
        <Tag x={96} y={104}>English</Tag>
        <Tag x={151} y={104} on w={42}>हिन्दी</Tag>
        <Tag x={206} y={104}>Español</Tag>
      </g>
    </>
  ),
};

/** The scene on its ground. Give it a height. */
export function ToolArt({ path, className = "" }: { path: string; className?: string }) {
  return (
    <span className={`app-art block overflow-hidden ${className}`} aria-hidden>
      <svg viewBox="0 0 300 132" className="app-lean block h-full w-full" fontFamily="inherit">
        {ART[path] ?? null}
      </svg>
    </span>
  );
}
