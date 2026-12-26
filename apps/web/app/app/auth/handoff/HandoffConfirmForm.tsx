"use client";

import { useEffect } from "react";

/**
 * The confirm form: the pairing code, then the button. A plain form post, since
 * the server answers with a 303 to the done page and nothing here needs script
 * to submit it.
 *
 * The action and the field name are written as literals rather than imported
 * from the shared handoff module, which pulls in node:crypto and must stay out
 * of the client bundle. The field name must stay "pairing", matching
 * APP_HANDOFF_PAIRING_FIELD.
 *
 * The expected code is deliberately NOT rendered anywhere on this page. The
 * whole point is that the user has to read it off the device that started the
 * handoff (CR-01); printing it here would let a lured victim satisfy the check
 * without ever looking at their app, which is exactly the tap the code exists
 * to prevent.
 */
export function HandoffConfirmForm({
  label,
  pairingLabel,
  pairingHelp,
  pairingError,
}: {
  label: string;
  pairingLabel: string;
  pairingHelp: string;
  pairingError: string | null;
}) {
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
      <label
        htmlFor="pairing"
        className="block text-sm font-medium text-[hsl(var(--foreground))]"
      >
        {pairingLabel}
      </label>
      <p className="mt-1 text-sm text-[hsl(var(--muted-foreground))]">
        {pairingHelp}
      </p>
      <input
        id="pairing"
        name="pairing"
        type="text"
        required
        maxLength={4}
        minLength={4}
        inputMode="text"
        autoComplete="off"
        autoCapitalize="characters"
        autoCorrect="off"
        spellCheck={false}
        autoFocus
        aria-invalid={pairingError !== null}
        aria-describedby={pairingError !== null ? "pairing-error" : undefined}
        className="mt-2 w-full rounded-lg border border-[hsl(var(--border))] bg-[hsl(var(--background))] px-4 py-3 text-center text-2xl font-mono uppercase tracking-[0.4em] text-[hsl(var(--foreground))]"
      />
      {pairingError !== null ? (
        <p
          id="pairing-error"
          role="alert"
          className="mt-2 text-sm text-[hsl(var(--destructive))]"
        >
          {pairingError}
        </p>
      ) : null}
      <button
        type="submit"
        className="mt-4 w-full rounded-lg bg-[hsl(var(--primary))] px-4 py-3 text-sm font-medium text-[hsl(var(--primary-foreground))] hover:opacity-90"
      >
        {label}
      </button>
    </form>
  );
}
