/** GET /api/icon[?size=200]: the app icon as a PNG (1024 px for the mini app manifest). */
import { ImageResponse } from "next/og";

export const dynamic = "force-static";

export function GET(req: Request) {
  const asked = Number(new URL(req.url).searchParams.get("size") ?? 1024);
  const size = asked === 200 ? 200 : 1024;
  const u = size / 1024;
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        background: "#0a0a0a",
      }}
    >
      <div
        style={{
          width: 620 * u,
          height: 620 * u,
          borderRadius: 140 * u,
          border: `${36 * u}px solid #f5f5f4`,
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
        }}
      >
        <div
          style={{
            width: 260 * u,
            height: 36 * u,
            background: "#f5f5f4",
            borderRadius: 18 * u,
          }}
        />
      </div>
    </div>,
    { width: size, height: size },
  );
}
