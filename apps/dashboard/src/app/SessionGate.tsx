import { useCallback, useEffect, useRef, useState, type ReactNode } from "react";
import { getSession, logOut, newSession, onSignedOut } from "../api/client.ts";
import { SAMPLE_DATA } from "../api/config.ts";
import type { Session } from "../api/types.ts";
import { Axolotl } from "../components/Axolotl.tsx";
import { forgetCachedPages } from "../components/liveResource.ts";
import { FailureMessage, focusPageHeading, FORBIDDEN_MESSAGE } from "../components/LoadStatus.tsx";
import { SessionContext } from "../components/SessionContext.tsx";
import { AccountScreen } from "../features/account/AccountScreen.tsx";
import { forgetDrafts } from "../features/application/answersDraft.ts";
import { answersDraft } from "../features/profile/answersDraft.ts";
import { draft } from "../features/profile/draft.ts";

type Gate =
  | { readonly step: "checking" }
  | { readonly step: "failed"; readonly forbidden: boolean }
  // `ended`: the session stopped during use, rather than never having been there or being logged out here.
  | { readonly step: "signed-out"; readonly ended: boolean }
  | { readonly step: "signed-in"; readonly session: Session };

// Removes everything this tab holds of an account: the unsaved drafts and the loaded pages.
function forget(): void {
  draft.reset();
  answersDraft.reset();
  forgetDrafts();
  forgetCachedPages();
}

// Shows the pages to a logged-in browser, and the login screen at every address otherwise.
function LiveGate({ children }: { readonly children: ReactNode }) {
  const [gate, setGate] = useState<Gate>({ step: "checking" });
  // Whose drafts and pages are in memory. They stay when a session ends by itself, for the same account to come back to.
  const holder = useRef<string | undefined>(undefined);
  const [check, setCheck] = useState(0);

  const enter = useCallback((session: Session): void => {
    if (holder.current !== undefined && holder.current !== session.email) forget();
    holder.current = session.email;
    newSession(session.email);
    setGate({ step: "signed-in", session });
  }, []);

  useEffect(() => {
    const controller = new AbortController();
    void getSession({ signal: controller.signal }).then((read) => {
      if (controller.signal.aborted) return;
      if (read.kind === "signed-in") enter(read.session);
      else if (read.kind === "signed-out") setGate({ step: "signed-out", ended: false });
      else setGate({ step: "failed", forbidden: read.forbidden });
    });
    return () => { controller.abort(); };
  }, [check, enter]);

  useEffect(
    () => onSignedOut(() => {
      setGate((now) => (now.step === "signed-in" ? { step: "signed-out", ended: true } : now));
    }),
    [],
  );

  // Another tab can log out, or log in to another account, and this one shares its cookie. So the account is asked for
  // again when you come back to this tab, so that it shows the right one. It is not what keeps a save from the wrong
  // account: each request names its account, and the server refuses it under another's cookie.
  const signedIn = gate.step === "signed-in";
  useEffect(() => {
    if (!signedIn) return undefined;
    const controller = new AbortController();
    const recheck = (): void => {
      if (document.visibilityState !== "visible") return;
      void getSession({ signal: controller.signal }).then((read) => {
        if (controller.signal.aborted) return;
        if (read.kind === "signed-out") setGate({ step: "signed-out", ended: true });
        else if (read.kind === "signed-in" && read.session.email !== holder.current) enter(read.session);
      });
    };
    window.addEventListener("focus", recheck);
    document.addEventListener("visibilitychange", recheck);
    return () => {
      controller.abort();
      window.removeEventListener("focus", recheck);
      document.removeEventListener("visibilitychange", recheck);
    };
  }, [signedIn, enter]);

  // After Retry the screen that held the focus is gone, so the page's heading takes it.
  useEffect(() => {
    if (signedIn && check > 0) focusPageHeading();
  }, [signedIn, check]);

  const leave = useCallback(async (): Promise<boolean> => {
    if (!(await logOut({ signal: new AbortController().signal }))) return false;
    holder.current = undefined;
    newSession();
    forget();
    setGate({ step: "signed-out", ended: false });
    return true;
  }, []);

  if (gate.step === "signed-in") {
    const { email } = gate.session;
    return (
      <SessionContext.Provider key={email} value={{ email, logOut: leave }}>
        {children}
      </SessionContext.Provider>
    );
  }
  if (gate.step === "signed-out") return <AccountScreen ended={gate.ended} onSignedIn={enter} />;
  return (
    <main className="account">
      <div className="account-column">
        <Axolotl state={gate.step === "checking" ? "recall" : "idle"} size={88} />
        {/* The heading that Retry gives the focus to, on this screen as on a page. */}
        <h1 id="view-heading" className="account-name" tabIndex={-1}>AxoFlow</h1>
        {gate.step === "checking" ? (
          <p role="status" className="small">Checking your login</p>
        ) : (
          <FailureMessage
            message={gate.forbidden ? FORBIDDEN_MESSAGE : "Couldn't check your login."}
            onRetry={() => {
              setGate({ step: "checking" });
              setCheck((count) => count + 1);
            }}
          />
        )}
      </div>
    </main>
  );
}

// The sample build has no API and no accounts.
export function SessionGate({ children }: { readonly children: ReactNode }) {
  return SAMPLE_DATA ? children : <LiveGate>{children}</LiveGate>;
}
