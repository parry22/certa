import type { Metadata } from "next";
import { ApiReference } from "../../components/api-reference";
import { specYaml } from "../../lib/content";
import { SANDBOX_API_URL } from "../../lib/site";

export const metadata: Metadata = { title: "API reference" };
export const dynamic = "force-static";

export default function Reference() {
  return (
    <div className="-mx-4">
      <h1 className="sr-only">API reference</h1>
      <ApiReference spec={specYaml()} serverUrl={SANDBOX_API_URL} />
    </div>
  );
}
