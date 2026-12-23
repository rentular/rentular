"use client";

import { useEffect } from "react";

/**
 * The confirm button. A plain form post: the server answers with a 303 to the
 * done page, so nothing here needs to submit it with script.
 *
 * The action mirrors the confirm route. The path is written as a literal rather
 * than imported from the shared handoff module, which pulls in node:crypto and
 * must stay out of the client bundle.
 */
export function HandoffConfirmForm({ label }: { label: string }) {
  useEffect(() => {
    // The link code arrives in the URL fragment. Drop it from the address bar
    // and from this history entry as soon as the page is up, so it does not sit
    // in a shared phone's address bar or come back on a Back navigation. The
    // value is never read, sent or logged: the server already holds it.
    if (window.location.hash !== "") {
      window.history.replaceState(null, "", window.location.pathname);
    }
  }, []);

  return (
    <form method="post" action="/api/app-handoff/confirm" className="mt-6">
      <button
        type="submit"
        className="w-full rounded-lg bg-[hsl(var(--primary))] px-4 py-3 text-sm font-medium text-[hsl(var(--primary-foreground))] hover:opacity-90"
      >
        {label}
      </button>
    </form>
  );
}
