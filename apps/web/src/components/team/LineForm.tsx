import { T } from "gt-react";
import { useState } from "react";

import { Button } from "../ui/button";
import { Input } from "../ui/input";

/** One line of text with a button: something to do, or an answer. */
export function LineForm(props: {
  readonly label: string;
  readonly placeholder: string;
  readonly maxLength: number;
  readonly busy: boolean;
  readonly onSubmit: (text: string) => Promise<boolean>;
  /** For one that was opened, and closes again when it is sent. */
  readonly onClose?: () => void;
}) {
  const [text, setText] = useState("");
  return (
    <form
      className="flex items-center gap-2 py-1"
      onSubmit={(event) => {
        event.preventDefault();
        if (text.trim() === "" || props.busy) return;
        void props.onSubmit(text.trim()).then((saved) => {
          if (!saved) return;
          setText("");
          props.onClose?.();
        });
      }}
    >
      <Input
        autoFocus={props.onClose !== undefined}
        size="sm"
        maxLength={props.maxLength}
        aria-label={props.label}
        placeholder={props.placeholder}
        value={text}
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === "Escape") props.onClose?.();
        }}
      />
      <Button type="submit" size="xs" disabled={text.trim() === "" || props.busy}>
        {props.onClose === undefined ? (
          <T context="verb, an answer">Send</T>
        ) : (
          <T context="verb">Add</T>
        )}
      </Button>
    </form>
  );
}
