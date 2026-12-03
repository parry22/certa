// The Lock button in React. The guide shows the region of this file;
// `pnpm --filter @certa/docs-site typecheck` checks it against packages/widget/src/react.ts.

declare const apiUrl: string;
declare const token: string;
declare const customerId: string;
declare function saveLock(lockId: string): void;

// #region react
import { LockButton } from "@certa-fx/widget/react";

// prettier-ignore
<LockButton apiUrl={apiUrl} token={token} customerId={customerId}
  amount="10000000" tenor={604800} onLocked={(lock) => saveLock(lock.id)} />
// #endregion
