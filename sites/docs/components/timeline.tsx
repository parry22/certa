/** A small labelled timeline: the one diagram style the Concepts page uses. */
export interface Mark {
  at: number; // 0..1 along the line
  label: string;
  sub?: string;
  tone?: "accent" | "muted" | "negative";
}

export function Timeline({
  marks,
  title,
  span,
}: {
  marks: Mark[];
  title: string;
  span?: [number, number, string];
}) {
  const x = (t: number) => 40 + t * 520;
  const colour = (m: Mark) =>
    m.tone === "negative"
      ? "var(--color-negative)"
      : m.tone === "muted"
        ? "var(--ink-muted)"
        : "var(--color-accent-600)";
  return (
    <figure className="my-5 rounded-lg border border-line bg-surface p-3">
      <svg viewBox="0 0 600 120" role="img" aria-label={title} className="h-auto w-full">
        <line x1="40" y1="50" x2="560" y2="50" stroke="var(--line)" strokeWidth="2" />
        {span ? (
          <>
            <rect
              x={x(span[0])}
              y="42"
              width={x(span[1]) - x(span[0])}
              height="16"
              rx="4"
              fill="var(--color-accent-100)"
              opacity="0.8"
            />
            <text
              x={(x(span[0]) + x(span[1])) / 2}
              y="34"
              textAnchor="middle"
              fontSize="12"
              fill="var(--ink-muted)"
            >
              {span[2]}
            </text>
          </>
        ) : null}
        {marks.map((m) => (
          <g key={m.label}>
            <circle cx={x(m.at)} cy="50" r="6" fill={colour(m)} />
            <text
              x={x(m.at)}
              y="80"
              textAnchor="middle"
              fontSize="13"
              fontWeight="600"
              fill="var(--ink)"
            >
              {m.label}
            </text>
            {m.sub ? (
              <text x={x(m.at)} y="98" textAnchor="middle" fontSize="11" fill="var(--ink-muted)">
                {m.sub}
              </text>
            ) : null}
          </g>
        ))}
      </svg>
      <figcaption className="sr-only">{title}</figcaption>
    </figure>
  );
}
