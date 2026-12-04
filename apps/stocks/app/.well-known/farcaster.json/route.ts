/**
 * GET /.well-known/farcaster.json: the mini app manifest (Base App and Farcaster clients).
 * The account association proves the domain belongs to the owner's Farcaster account: the
 * owner signs it (Base Build's manifest tool) and sets the three MINIAPP_ACCOUNT_* variables.
 * Until then the manifest is served unsigned.
 */
import { NextResponse } from "next/server";
import { APP_DESCRIPTION, APP_NAME, APP_TAGLINE, siteOrigin } from "../../../lib/site";

export const dynamic = "force-dynamic";

export function GET(req: Request) {
  const origin = siteOrigin(req);
  const header = process.env.MINIAPP_ACCOUNT_HEADER;
  const payload = process.env.MINIAPP_ACCOUNT_PAYLOAD;
  const signature = process.env.MINIAPP_ACCOUNT_SIGNATURE;
  return NextResponse.json({
    ...(header && payload && signature
      ? { accountAssociation: { header, payload, signature } }
      : {}),
    miniapp: {
      version: "1",
      name: APP_NAME,
      homeUrl: origin,
      iconUrl: `${origin}/api/icon`,
      splashImageUrl: `${origin}/api/icon?size=200`,
      splashBackgroundColor: "#0a0a0a",
      subtitle: APP_TAGLINE,
      description: APP_DESCRIPTION,
      tagline: "Forwards, collars, earnings locks",
      primaryCategory: "finance",
      tags: ["stocks", "forwards", "usdc", "base", "testnet"],
      heroImageUrl: `${origin}/api/og`,
      ogTitle: APP_NAME,
      ogDescription: APP_TAGLINE,
      ogImageUrl: `${origin}/api/og`,
      requiredChains: ["eip155:84532"],
      // A testnet demo: keep it out of the mini app directory's search.
      noindex: true,
    },
  });
}
