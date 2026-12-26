import { useGT } from "gt-react";

/** Shows the older messages an answer repeats at its end, which the conversation has already. */
export function EarlierMessagesButton(props: {
  readonly open: boolean;
  readonly onClick: () => void;
}) {
  const gt = useGT();
  return (
    <button
      type="button"
      aria-expanded={props.open}
      aria-label={gt`Show the earlier messages it quotes`}
      onClick={props.onClick}
      className="w-fit cursor-pointer rounded-md bg-muted px-2 text-xs leading-4 outline-none hover:bg-accent focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
    >
      •••
    </button>
  );
}
