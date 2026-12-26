import DOMPurify from "dompurify";

const REMOTE = /^\s*(?:https?:)?\/\//i;
const REMOTE_BACKGROUND =
  /background\s*=\s*["']?\s*(?:https?:)?\/\/|url\(\s*["']?\s*(?:https?:)?\/\//i;
const OPENS_OUTSIDE = /^(?:https?:|mailto:|tel:)/i;
/** What gives a mail a look of its own. Without it, it is just words, shown in the app's colors. */
const STYLED = /<(?:style|table|center|font)\b|bgcolor|background|(?:^|[\s;"'])color\s*:/i;
const FORWARDED = /^\s*-{5,}\s*forwarded message|begin forwarded message:/i;
const QUOTE =
  ".gmail_quote, .yahoo_quoted, .protonmail_quote, blockquote[type=cite], #divRplyFwdMsg, #appendonsend";
/** Outlook marks only where the older message starts: the rest of the mail is it. */
const REST_IS_QUOTE = "#divRplyFwdMsg, #appendonsend";

const FORBID_TAGS =
  "audio base button dialog form input link math meta option select source svg template textarea title track video".split(
    " ",
  );

export const SHOWS_EARLIER = "t4-shows-earlier";

export interface EmailLook {
  /** The app's text and link colors, for a mail without a look of its own. */
  readonly text: string;
  readonly link: string;
  /** `-webkit-font-smoothing`, which a frame does not take over. */
  readonly smoothing: string;
  readonly dark: boolean;
}

/** A dot nobody can see, which is there to tell the sender that a mail was opened. */
const isTracker = (image: HTMLImageElement) =>
  [image.getAttribute("width"), image.getAttribute("height")].some(
    (size) => size !== null && /^\s*[0-2]\s*(?:px)?\s*$/.test(size),
  ) || /(?:^|;)\s*(?:max-)?(?:width|height)\s*:\s*[0-2]px/i.test(image.getAttribute("style") ?? "");

/** Marks the older messages an answer drags along at its end, and says whether it has any. */
function markQuote(body: Element): boolean {
  const quote = body.querySelector(QUOTE);
  if (quote === null || FORWARDED.test(quote.textContent)) return false;
  const doc = body.ownerDocument;
  const before = doc.createRange();
  before.setStart(body, 0);
  before.setEndBefore(quote);
  // A mail that is nothing but a quote stays open.
  if (before.toString().trim() === "") return false;
  const quoted: Array<Node> = [quote];
  if (quote.matches(REST_IS_QUOTE)) {
    for (let next = quote.nextSibling; next !== null; next = next.nextSibling) quoted.push(next);
  }
  const earlier = doc.createElement("div");
  earlier.className = "t4-earlier";
  quote.before(earlier);
  earlier.append(...quoted);
  return true;
}

const styleSheet = (own: boolean, { text, link, dark }: EmailLook) => `
:root{color-scheme:${dark && !own ? "dark" : "light"}}
html{height:auto!important;overflow-x:auto;overflow-y:hidden}
body{display:flow-root!important;position:relative!important;height:auto!important;min-height:0!important;margin:0!important;overflow-wrap:anywhere}
img{max-width:100%}
img:not([src]){display:none}
pre{white-space:pre-wrap}
body:not(.${SHOWS_EARLIER}) .t4-earlier{display:none!important}
${own ? "" : `body{background:transparent;color:${text}}a{color:${link}}`}`;

/** Comes before the mail's own styles, so those win. */
const baseStyleSheet = (own: boolean, { smoothing }: EmailLook) =>
  `body{font:14px/1.55 system-ui,-apple-system,"Segoe UI",sans-serif;-webkit-font-smoothing:${smoothing}${own ? ";padding:16px;background:#fff;color:#1f1f1f" : ""}}`;

/**
 * A mail as a page for a frame that cannot run scripts. Nothing in it may load from the network
 * unless `pictures` is on: from a picture, a sender learns that, when and where a mail was read.
 */
export function emailDocument(
  html: string,
  options: { readonly pictures: boolean; readonly foldQuotes: boolean; readonly look: EmailLook },
): {
  readonly srcDoc: string;
  readonly hidesPictures: boolean;
  /** Older messages are left out until the page's body has the class `SHOWS_EARLIER`. */
  readonly hidesEarlier: boolean;
} {
  const { pictures, foldQuotes, look } = options;
  const root = DOMPurify.sanitize(
    // Outlook wraps its styles in a comment, for which the sanitizer would drop them all.
    html.replace(/(<style\b[^<>]{0,500}>)\s*<!--/gi, "$1").replace(/-->\s*(<\/style>)/gi, "$1"),
    {
      WHOLE_DOCUMENT: true,
      RETURN_DOM: true,
      FORBID_TAGS,
      // A picture that waits to load would change the height after everything was measured.
      FORBID_ATTR: [
        "autofocus",
        "contenteditable",
        "loading",
        "popover",
        "popovertarget",
        "tabindex",
      ],
    },
  ) as HTMLHtmlElement;
  const head = root.querySelector("head")!;
  const body = root.querySelector("body")!;
  let hidesPictures = !pictures && REMOTE_BACKGROUND.test(root.outerHTML);
  for (const image of body.querySelectorAll("img")) {
    const source = image.getAttribute("src") ?? "";
    if (/^cid:/i.test(source)) {
      image.dataset.cid = source.slice(4);
      image.removeAttribute("src");
    } else if (REMOTE.test(source)) {
      if (isTracker(image)) {
        image.remove();
      } else if (!pictures) {
        image.removeAttribute("src");
        hidesPictures = true;
      }
    } else if (!/^\s*data:image\//i.test(source)) {
      image.removeAttribute("src");
    }
    if (!pictures) image.removeAttribute("srcset");
  }
  for (const link of body.querySelectorAll("a, area")) {
    const href = link.getAttribute("href")?.trim() ?? "";
    // Anything else would open inside the app, whose address the frame inherits.
    if (!OPENS_OUTSIDE.test(href)) {
      link.removeAttribute("href");
      continue;
    }
    link.setAttribute("target", "_blank");
    link.setAttribute("rel", "noopener noreferrer");
    link.setAttribute("title", href);
  }
  const own = STYLED.test(html);
  const hidesEarlier = foldQuotes && markQuote(body);

  const doc = root.ownerDocument;
  const add = (tag: "base" | "meta" | "style", attributes: Record<string, string>, text = "") => {
    const element = doc.createElement(tag);
    for (const [name, value] of Object.entries(attributes)) element.setAttribute(name, value);
    element.textContent = text;
    return element;
  };
  head.prepend(
    add("meta", { charset: "utf-8" }),
    add("meta", {
      "http-equiv": "Content-Security-Policy",
      content: `default-src 'none'; style-src 'unsafe-inline'; font-src data:; img-src data: blob:${pictures ? " https: http:" : ""}`,
    }),
    // The frame inherits the app's address: what a mail names without a host must not reach it.
    add("base", { href: "https://mail.invalid/" }),
    add("meta", { name: "referrer", content: "no-referrer" }),
    add("meta", { name: "viewport", content: "width=device-width,initial-scale=1" }),
    add("style", {}, baseStyleSheet(own, look)),
  );
  head.append(add("style", {}, styleSheet(own, look)));
  return { srcDoc: `<!doctype html>${root.outerHTML}`, hidesPictures, hidesEarlier };
}
