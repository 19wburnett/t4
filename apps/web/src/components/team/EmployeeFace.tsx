import { cn } from "~/lib/utils";

const COLORS = [
  { body: "fill-amber-400", line: "fill-amber-950 stroke-amber-950" },
  { body: "fill-sky-400", line: "fill-sky-950 stroke-sky-950" },
  { body: "fill-rose-400", line: "fill-rose-950 stroke-rose-950" },
  { body: "fill-emerald-400", line: "fill-emerald-950 stroke-emerald-950" },
  { body: "fill-violet-400", line: "fill-violet-950 stroke-violet-950" },
  { body: "fill-orange-400", line: "fill-orange-950 stroke-orange-950" },
  { body: "fill-teal-400", line: "fill-teal-950 stroke-teal-950" },
  { body: "fill-fuchsia-400", line: "fill-fuchsia-950 stroke-fuchsia-950" },
] as const;

const SHAPES = [
  <circle key="round" cx="20" cy="20" r="19" />,
  <rect key="square" x="1.5" y="1.5" width="37" height="37" rx="11" />,
  <path key="hexagon" d="M20 1.5 36 10.7v18.6L20 38.5 4 29.3V10.7Z" strokeLinejoin="round" />,
] as const;

const LOOKS = [
  <g key="smile">
    <circle cx="14" cy="18" r="2.1" />
    <circle cx="26" cy="18" r="2.1" />
    <path d="M13.5 25c3.6 4 9.4 4 13 0" fill="none" />
  </g>,
  <g key="calm">
    <path d="M12 18c1-1.8 3.4-1.8 4.4 0M23.6 18c1-1.8 3.4-1.8 4.4 0" fill="none" />
    <path d="M14.5 25c3 2.6 8 2.6 11 0" fill="none" />
  </g>,
  <g key="wink">
    <circle cx="14" cy="18" r="2.1" />
    <path d="M23.5 18.5h5M15 25.5c3 2.8 7 2.8 10 0" fill="none" />
  </g>,
] as const;

/** The same face for the same employee everywhere, without storing one. */
function lookOf(employeeId: string) {
  let hash = 140_222;
  for (const char of employeeId) hash = Math.imul(hash ^ char.codePointAt(0)!, 16_777_619) >>> 0;
  hash = (hash ^ (hash >>> 13)) >>> 0;
  return {
    color: COLORS[hash % COLORS.length]!,
    shape: SHAPES[Math.floor(hash / COLORS.length) % SHAPES.length]!,
    look: LOOKS[Math.floor(hash / (COLORS.length * SHAPES.length)) % LOOKS.length]!,
  };
}

/** Decorative: whoever shows it also writes the name. */
export function EmployeeFace(props: {
  readonly employeeId: string;
  readonly className?: string;
  readonly dimmed?: boolean;
}) {
  const { color, shape, look } = lookOf(props.employeeId);
  return (
    <svg
      viewBox="0 0 40 40"
      aria-hidden
      className={cn("size-7 shrink-0", props.dimmed && "opacity-45 grayscale", props.className)}
    >
      <g className={color.body}>{shape}</g>
      <g className={color.line} strokeWidth="2.4" strokeLinecap="round">
        {look}
      </g>
    </svg>
  );
}
