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
    <ActionButton label="Write it again" busy="Asking" kind="sec" press="write-again" presses={presses} onPress={presses.writeAgain} />
  );
}

export function AskAgainButton({
  presses,
  comment,
  kind,
}: {
  readonly presses: LetterPresses;
  readonly comment: string;
  readonly kind: "pri" | "sec";
}) {
  return (
    <ActionButton label="Ask again" busy="Asking" kind={kind} press="ask-again" presses={presses} onPress={() => { presses.askAgain(comment); }} />
  );
}

export function CommentField({
  comment,
  onComment,
  placeholder,
}: {
  readonly comment: string;
  readonly onComment: (comment: string) => void;
  readonly placeholder: string;
}) {
  return (
    <input
      className="inp comment"
      value={comment}
      maxLength={COMMENT_LIMIT}
      placeholder={placeholder}
      aria-label="Comment for the Writer"
      onChange={(event) => { onComment(event.target.value); }}
    />
  );
}

// The action card under a letter. `version` is the letter on the screen; without it there is nothing to approve.
// `takeBackAbove` says the page already has Take back above its tabs, so the card has none.
export function LetterActions({
  presses,
  version,
  comment,
  onComment,
  takeBackAbove,
}: {
  readonly takeBackAbove: boolean;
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
        <CommentField
          comment={comment}
          onComment={onComment}
          placeholder={version === undefined ? "Send it back with a comment" : "Or send it back with a comment"}
        />
        <AskAgainButton presses={presses} comment={comment} kind="sec" />
        {takeBackAbove ? null : <TakeBackButton presses={presses} />}
      </div>
      {version === undefined ? null : (
        <div className="small">Only you can approve. AxoFlow can&apos;t send applications yet.</div>
      )}
    </section>
  );
}
