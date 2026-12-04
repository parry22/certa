/** GET /api/og: the share image (3:2, as mini app embeds and Open Graph use). */
import { ImageResponse } from "next/og";
import { APP_NAME, APP_TAGLINE } from "../../../lib/site";

export const dynamic = "force-static";

export function GET() {
  return new ImageResponse(
    <div
      style={{
        width: "100%",
        height: "100%",
        display: "flex",
        flexDirection: "column",
        justifyContent: "space-between",
        padding: 80,
        background: "#0a0a0a",
        color: "#f5f5f4",
        fontFamily: "sans-serif",
      }}
    >
      <div style={{ fontSize: 34, color: "#a8a29e", display: "flex" }}>{APP_NAME}</div>
      <div style={{ display: "flex", flexDirection: "column" }}>
        <div style={{ fontSize: 88, lineHeight: 1.05, display: "flex" }}>{APP_TAGLINE}.</div>
        <div style={{ fontSize: 34, color: "#a8a29e", marginTop: 28, display: "flex" }}>
          Forwards · Earnings locks · Zero-cost collars · settled in USDC on Base
        </div>
      </div>
      <div style={{ fontSize: 26, color: "#78716c", display: "flex" }}>
        Base Sepolia testnet · Not available to US persons
      </div>
    </div>,
    { width: 1200, height: 800 },
  );
}
