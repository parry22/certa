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
      }}
    />
  );
}
