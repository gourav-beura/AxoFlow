import type { LetterPresses, Press } from "./letterPresses.ts";
import { Icon } from "../../components/Icon.tsx";

export const COMMENT_LIMIT = 1000;

function ActionButton({
  label,
  busy,
  kind,
  press,
  presses,
  onPress,
  icon = false,
}: {
  readonly label: string;
  // What it says while it is being sent.
  readonly busy: string;
  readonly kind: "pri" | "sec";
  readonly press: Press;
  readonly presses: LetterPresses;
  readonly onPress: () => void;
  readonly icon?: boolean;
}) {
  const sending = presses.sending === press;
  return (
    <button
      type="button"
      className={`btn ${kind}`}
      aria-disabled={presses.sending !== undefined}
      onClick={(event) => {
        // The second click of a double click must not press what appears in this button's place.
        if (event.detail > 1) return;
        onPress();
      }}
    >
      {icon ? <Icon name="check" size={14} stroke={2.4} /> : null}
      {sending ? busy : label}
    </button>
  );
}

export function TakeBackButton({ presses }: { readonly presses: LetterPresses }) {
  return (
    <ActionButton label="Take back" busy="Taking back" kind="sec" press="take-back" presses={presses} onPress={presses.takeBack} />
  );
}

export function WriteButton({ presses }: { readonly presses: LetterPresses }) {
  return <ActionButton label="Write the letter" busy="Starting" kind="pri" press="write" presses={presses} onPress={presses.write} />;
}

export function WriteAgainButton({ presses }: { readonly presses: LetterPresses }) {
  return (
    <ActionButton label="Write it again" busy="Asking" kind="sec" press="ask-again" presses={presses} onPress={() => { presses.askAgain(""); }} />
  );
}

// The action card under a letter. `version` is the letter on the screen; without it there is nothing to approve.
export function LetterActions({
  presses,
  version,
  comment,
  onComment,
}: {
  readonly presses: LetterPresses;
  readonly version: number | undefined;
  readonly comment: string;
  readonly onComment: (comment: string) => void;
}) {
  return (
    <section className="card cardp stack">
      <div className="row wrap">
        {version === undefined ? null : (
          <ActionButton
            label="Approve the letter"
            busy="Approving"
            kind="pri"
            press="approve"
            presses={presses}
            onPress={() => { presses.approve(version); }}
            icon
          />
        )}
        <input
          className="inp comment"
          value={comment}
          maxLength={COMMENT_LIMIT}
          placeholder="Or send it back with a comment"
          aria-label="Comment for the Writer"
          onChange={(event) => { onComment(event.target.value); }}
        />
        <ActionButton label="Ask again" busy="Asking" kind="sec" press="ask-again" presses={presses} onPress={() => { presses.askAgain(comment); }} />
        <TakeBackButton presses={presses} />
      </div>
      {version === undefined ? null : (
        <div className="small">Only you can approve. AxoFlow can&apos;t fill in or send applications yet.</div>
      )}
    </section>
  );
}
