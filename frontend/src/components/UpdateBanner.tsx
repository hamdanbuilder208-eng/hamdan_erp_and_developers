import * as React from "react";
import { RefreshCw } from "lucide-react";

// The built app's own script, e.g. /assets/index-DBxG7P0h.js. Its name changes
// with every deploy, so a different name in the server's index.html means a
// newer version is live. Empty in dev (no hashed bundle), which turns this off.
const currentBundle = () =>
  document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/index-"]')?.getAttribute("src") ??
  "";

const CHECK_EVERY_MS = 5 * 60 * 1000;

/** Tells a tab that has been open across a deploy that a new version is out,
 * so people don't keep working on an old screen without new features. */
export function UpdateBanner() {
  const [updateReady, setUpdateReady] = React.useState(false);

  React.useEffect(() => {
    const mine = currentBundle();
    if (!mine) return;

    let stopped = false;
    const check = async () => {
      if (stopped || document.visibilityState !== "visible") return;
      try {
        const html = await (await fetch("/index.html", { cache: "no-store" })).text();
        const live = html.match(/src="(\/assets\/index-[^"]+\.js)"/)?.[1];
        if (live && live !== mine) setUpdateReady(true);
      } catch {
        // Offline or server restarting — try again on the next check.
      }
    };

    const timer = window.setInterval(check, CHECK_EVERY_MS);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("focus", check);
    return () => {
      stopped = true;
      window.clearInterval(timer);
      document.removeEventListener("visibilitychange", check);
      window.removeEventListener("focus", check);
    };
  }, []);

  if (!updateReady) return null;
  return (
    <div className="fixed bottom-4 left-1/2 z-[100] flex -translate-x-1/2 items-center gap-3 rounded-xl border border-white/10 bg-navy-900 px-4 py-3 text-sm text-white shadow-lg print:hidden">
      <span>A new version of the ERP is available.</span>
      <button
        type="button"
        onClick={() => window.location.reload()}
        className="inline-flex items-center gap-1.5 rounded-lg bg-brand-600 px-3 py-1.5 font-medium text-white hover:bg-brand-500"
      >
        <RefreshCw className="h-3.5 w-3.5" />
        Refresh
      </button>
    </div>
  );
}
