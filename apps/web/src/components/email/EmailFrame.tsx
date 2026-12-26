import * as Schema from "effect/Schema";
import { T, useGT } from "gt-react";
import { useEffect, useRef, useState } from "react";

import { useLocalStorage } from "~/hooks/useLocalStorage";
import { useTheme } from "~/hooks/useTheme";
import { observeResize } from "~/lib/observeResize";

import { Button } from "../ui/button";
import { EarlierMessagesButton } from "./EarlierMessagesButton";
import { emailDocument, type EmailLook, SHOWS_EARLIER } from "./emailHtml";

const ALWAYS_SHOW_PICTURES_KEY = "t4:email-pictures:v1";

const readLook = (dark: boolean): EmailLook => {
  const style = getComputedStyle(document.documentElement);
  return {
    text: style.getPropertyValue("--foreground"),
    link: style.getPropertyValue("--primary"),
    smoothing: style.getPropertyValue("-webkit-font-smoothing") || "auto",
    dark,
  };
};

const SMALLEST_FIT = 0.4;

/** Sizes the frame to its mail, which is drawn smaller where it is too wide for the screen. */
function fit(frame: HTMLIFrameElement) {
  const body = frame.contentDocument?.body;
  if (!body) return;
  body.style.zoom = "1";
  const width = frame.clientWidth;
  const wide = body.ownerDocument.documentElement.scrollWidth;
  // What sticks out of the body covers the margin on its right.
  const margin = parseFloat(getComputedStyle(body).paddingRight);
  const zoom = width > 0 && wide > width ? Math.max(SMALLEST_FIT, width / (wide + margin)) : 1;
  body.style.zoom = String(zoom);
  // The second is taller where something in the mail is placed outside its flow.
  const height = Math.max(body.getBoundingClientRect().height, body.scrollHeight * zoom);
  frame.style.height = `${Math.ceil(height)}px`;
}

const LOOK_AGAIN_MS = 50;
const LOOKS_MAX = 60;

/** Calls back once the pictures are drawn. Safari tells no script about that in such a frame. */
function onceDrawn(images: ReadonlyArray<HTMLImageElement>, done: () => void, looks = 0) {
  if (looks === LOOKS_MAX || images.every(({ complete }) => complete)) {
    done();
    return;
  }
  setTimeout(() => onceDrawn(images, done, looks + 1), LOOK_AGAIN_MS);
}

function showInline(frame: HTMLIFrameElement, pictures: ReadonlyMap<string, string>) {
  const images = frame.contentDocument?.querySelectorAll<HTMLImageElement>("img[data-cid]") ?? [];
  const added = [...images].filter((image) => {
    const url = pictures.get(image.dataset.cid ?? "");
    if (url === undefined || image.src === url) return false;
    image.src = url;
    return true;
  });
  if (added.length > 0) onceDrawn(added, () => fit(frame));
}

/**
 * A mail with its own styling. The frame shares the app's origin, so its height can be read, and
 * runs no scripts, so nothing in it can use that. Safari runs none of the app's listeners in such
 * a frame either, so everything that changes a mail's height happens out here.
 */
export function EmailFrame(props: {
  readonly html: string;
  /** Pictures inside the text, by the name the mail gives them, as they arrive. */
  readonly inline: ReadonlyMap<string, string>;
  readonly foldQuotes: boolean;
}) {
  const gt = useGT();
  const [alwaysPictures, setAlwaysPictures] = useLocalStorage(
    ALWAYS_SHOW_PICTURES_KEY,
    false,
    Schema.Boolean,
  );
  const [pictures, setPictures] = useState(false);
  const [showsEarlier, setShowsEarlier] = useState(false);
  const frameRef = useRef<HTMLIFrameElement>(null);
  const { theme, resolvedTheme, themeHalves } = useTheme();
  const [look, setLook] = useState(() => readLook(resolvedTheme === "dark"));
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reads the theme's colors from the page once they are applied, as the frame cannot inherit them
  useEffect(() => {
    // oxlint-disable-next-line react/set-state-in-effect -- useTheme applies the palette after this renders
    setLook(readLook(resolvedTheme === "dark"));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- the theme's name and halves change the palette
  }, [theme, resolvedTheme, themeHalves]);
  const { srcDoc, hidesPictures, hidesEarlier } = emailDocument(props.html, {
    pictures: pictures || alwaysPictures,
    foldQuotes: props.foldQuotes,
    look,
  });

  const onLoad = (frame: HTMLIFrameElement) => {
    const inside = frame.contentDocument;
    const view = frame.ownerDocument.defaultView;
    if (inside === null || view === null) return;
    inside.body.classList.toggle(SHOWS_EARLIER, showsEarlier);
    showInline(frame, props.inline);
    fit(frame);
    // The app's shortcuts keep working after a click into the mail.
    inside.addEventListener("keydown", (event) => {
      if (!(event.metaKey || event.ctrlKey || event.altKey || event.key === "Escape")) return;
      const { key, code, metaKey, ctrlKey, altKey, shiftKey } = event;
      const passedOn = new view.KeyboardEvent("keydown", {
        key,
        code,
        metaKey,
        ctrlKey,
        altKey,
        shiftKey,
        bubbles: true,
        cancelable: true,
      });
      if (!frame.dispatchEvent(passedOn)) event.preventDefault();
    });
  };
  const toggleEarlier = () => {
    setShowsEarlier(!showsEarlier);
    const frame = frameRef.current;
    frame?.contentDocument?.body.classList.toggle(SHOWS_EARLIER, !showsEarlier);
    if (frame) fit(frame);
  };
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- puts pictures that arrive into the mail on screen, instead of loading it again
  useEffect(() => {
    if (frameRef.current !== null) showInline(frameRef.current, props.inline);
  }, [props.inline]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- follows the width of the pane the frame is in
  useEffect(() => {
    const frame = frameRef.current;
    if (frame?.parentElement == null) return;
    let width = frame.clientWidth;
    return observeResize(frame.parentElement, () => {
      if (frame.clientWidth === width) return;
      width = frame.clientWidth;
      fit(frame);
    });
  }, []);

  return (
    <div className="flex flex-col gap-2">
      {hidesPictures ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
          <span className="min-w-0 flex-1 basis-48">
            <T>Pictures are hidden, so the sender can't tell that you read this.</T>
          </span>
          <span className="flex gap-1">
            <Button size="xs" variant="outline" onClick={() => setPictures(true)}>
              <T>Show pictures</T>
            </Button>
            <Button size="xs" variant="ghost-muted" onClick={() => setAlwaysPictures(true)}>
              <T context="button, shows the pictures in every email from now on">Always show</T>
            </Button>
          </span>
        </div>
      ) : null}
      <iframe
        ref={frameRef}
        title={gt`Email`}
        srcDoc={srcDoc}
        // Never scripts: with the app's origin they could act as whoever is signed in.
        sandbox="allow-same-origin allow-popups allow-popups-to-escape-sandbox"
        className="block h-0 w-full rounded-lg"
        style={{ colorScheme: look.dark ? "dark" : "light" }}
        onLoad={(event) => onLoad(event.currentTarget)}
      />
      {hidesEarlier ? <EarlierMessagesButton open={showsEarlier} onClick={toggleEarlier} /> : null}
    </div>
  );
}
