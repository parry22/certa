"use client";

import { ApiReferenceReact } from "@scalar/api-reference-react";
import "@scalar/api-reference-react/style.css";

/**
 * Scalar's open-source reference (decision X4). "Try it" sends requests from the reader's
 * browser straight to the sandbox API (no proxy: the sandbox allows the docs origin), and the
 * key they paste stays in this tab. Scalar's hosted extras (AI agent, toolbar) are off, so
 * nothing about the reader or their key goes to a third party.
 */
export function ApiReference({ spec, serverUrl }: { spec: string; serverUrl: string }) {
  return (
    <ApiReferenceReact
      configuration={{
        content: spec,
        servers: [{ url: serverUrl, description: "Sandbox" }],
        hideClientButton: false,
        hideModels: false,
        withDefaultFonts: false,
        persistAuth: false,
        authentication: { preferredSecurityScheme: "apiKey" },
        // Unset, Scalar sends non-local requests through proxy.scalar.com, key included. An
        // empty string turns the proxy off; the sandbox API allows this origin (CORS) instead.
        proxyUrl: "",
        showDeveloperTools: "never",
        agent: { disabled: true },
        hideDarkModeToggle: true,
        // The site's dark field and type (design system in @certa/ui).
        darkMode: true,
        forceDarkModeState: "dark",
        customCss: `.dark-mode {
  --scalar-background-1: #0a0a0a;
  --scalar-background-2: #131313;
  --scalar-background-3: #1b1b1b;
  --scalar-border-color: rgba(255, 255, 255, 0.09);
  --scalar-color-1: #ffffff;
  --scalar-color-2: #8c8c8c;
  --scalar-color-3: #5a5a5a;
  --scalar-color-accent: #ffffff;
}
.scalar-app { --scalar-font: var(--font-geist-sans); --scalar-font-code: var(--font-geist-mono); }`,
      }}
    />
  );
}
