/// <reference types="mdx" />
import type { MDXProps } from "mdx/types";
import type { JSX } from "react";
import type { PostSlug } from "./posts";

type Body = (props: MDXProps & { name: string }) => JSX.Element;

/** Each post's MDX text, loaded only when its page renders. */
export const BODIES: Record<PostSlug, () => Promise<{ default: Body }>> = {
  "why-stablecoin-businesses-need-fx-certainty": () =>
    import("./why-stablecoin-businesses-need-fx-certainty.mdx"),
  "how-weaveos-hedges-your-lock": () => import("./how-weaveos-hedges-your-lock.mdx"),
};
