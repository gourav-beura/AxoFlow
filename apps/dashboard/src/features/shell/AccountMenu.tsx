import { useContext, useEffect, useRef, useState } from "react";
import { Icon } from "../../components/Icon.tsx";
import { SessionContext, type Account } from "../../components/SessionContext.tsx";

// The account button, with the email and Log out below it. It closes with Escape, with a press elsewhere and when the
// keyboard leaves it.
function Menu({ account }: { readonly account: Account }) {
  const [open, setOpen] = useState(false);
  const [leaving, setLeaving] = useState(false);
  const [failed, setFailed] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const button = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return undefined;
    const outside = (event: Event): void => {
      if (event.target instanceof Node && box.current?.contains(event.target) === false) setOpen(false);
    };
    // Heard on the document: a press with the mouse leaves the focus outside the menu in Safari.
    const escape = (event: KeyboardEvent): void => {
      if (event.key !== "Escape") return;
      setOpen(false);
      button.current?.focus();
    };
    document.addEventListener("pointerdown", outside);
    document.addEventListener("keydown", escape);
    return () => {
      document.removeEventListener("pointerdown", outside);
      document.removeEventListener("keydown", escape);
    };
  }, [open]);

  const leave = async (): Promise<void> => {
    if (leaving) return;
    setLeaving(true);
    setFailed(false);
    // On success the whole page goes, this menu with it.
    if (!(await account.logOut())) {
      setLeaving(false);
      setFailed(true);
      // The panel may have been closed meanwhile, and a person must hear that they are still logged in.
      setOpen(true);
    }
  };

  return (
    <div
      ref={box}
      className="account-menu"
      onBlur={(event) => {
        // A press on empty space names no new element, and the listener above sees it.
        if (event.relatedTarget instanceof Node && !event.currentTarget.contains(event.relatedTarget)) setOpen(false);
      }}
    >
      <button
        ref={button}
        type="button"
        className="ibtn"
        aria-label="Account"
        title="Account"
        aria-expanded={open}
        aria-controls="account-panel"
        onClick={() => {
          setFailed(false);
          setOpen((now) => !now);
        }}
      >
        <Icon name="user" stroke={2} />
      </button>
      <div id="account-panel" className="card cardp stack account-panel" hidden={!open}>
        <p className="plain">{account.email}</p>
        {failed ? <p role="alert" className="bad">Couldn&apos;t log out. Try again.</p> : null}
        <button type="button" className="btn sec" aria-disabled={leaving} onClick={() => { void leave(); }}>
          Log out
        </button>
        <p role="status" className="small account-status">{leaving ? "Logging out" : ""}</p>
      </div>
    </div>
  );
}

export function AccountMenu() {
  const account = useContext(SessionContext);
  return account === undefined ? null : <Menu account={account} />;
}
