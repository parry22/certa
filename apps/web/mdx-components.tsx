import type { MDXComponents } from "mdx/types";

// Required by @next/mdx in the App Router: the blog's typography, in the site's look.
const components: MDXComponents = {
  h2: (props) => <h2 className="mt-12 text-2xl font-normal tracking-tight text-white" {...props} />,
  h3: (props) => <h3 className="mt-8 text-lg font-medium text-white" {...props} />,
  p: (props) => <p className="mt-4 text-[16px] leading-relaxed text-[#b3b3b3]" {...props} />,
  ul: (props) => (
    <ul className="mt-4 list-disc space-y-2 pl-5 text-[16px] text-[#b3b3b3]" {...props} />
  ),
  ol: (props) => (
    <ol className="mt-4 list-decimal space-y-2 pl-5 text-[16px] text-[#b3b3b3]" {...props} />
  ),
  a: (props) => <a className="text-white underline underline-offset-4" {...props} />,
  strong: (props) => <strong className="font-medium text-white" {...props} />,
  code: (props) => <code className="font-mono-ui text-[0.9em] text-white" {...props} />,
};

export function useMDXComponents(): MDXComponents {
  return components;
}
