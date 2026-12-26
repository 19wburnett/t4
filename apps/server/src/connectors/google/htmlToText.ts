import { parseFragment } from "parse5";

const HTML_MAX_CHARS = 2_000_000;
const LINK_MAX_CHARS = 2_000;
const QUOTE_MARKS_MAX = 10;
/** Different named characters looked up in one mail. There are about 2,200. */
const ENTITIES_MAX = 5_000;

const words = (text: string) => new Set(text.split(" "));
/** Elements whose content is no text of the mail, or that hold it in a way of their own. */
const RAW = words("iframe noembed noframes script style textarea title xmp");
const VOID = words(
  "area base br col embed hr img input link meta param source track wbr command keygen",
);
const LINE = words(
  "address article aside dd div dl dt figure footer form header hr li main nav ol pre section table tr ul",
);
const PARAGRAPH = words("p h1 h2 h3 h4 h5 h6");
/** Elements another of the same name ends, as their own end can be left out. */
const ENDS_ITSELF = words("dd dt li p td th tr");
const ATTRIBUTES = words("alt href src style");

const TAG = /<(\/?)([a-z][^\s/>]*)/iy;
const ATTRIBUTE = /[\s/]*([^\s/>=]+)(?:\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]*)))?/y;
// Senders pad the preview line of an inbox with these.
const INVISIBLE = /[\u00ad\u034f\u200b-\u200d\u2060\ufeff]/g;

interface MailReader {
  readonly onText: (text: string) => void;
  readonly onStart: (name: string, attributes: ReadonlyMap<string, string>) => void;
  readonly onEnd: (name: string) => void;
}

/** Characters written by name or number, such as `&eacute;` and `&#8211;`. */
const makeDecoder = () => {
  const known = new Map<string, string>();
  const lookUp = (entity: string, hex: string | undefined, decimal: string | undefined) => {
    const code = hex === undefined ? Number(decimal ?? 0) : Number.parseInt(hex, 16);
    // The parser knows what old programs mean by the numbers below these.
    if (code > 159 && code <= 0x10_ff_ff) return String.fromCodePoint(code);
    const found = known.get(entity);
    if (found !== undefined || known.size >= ENTITIES_MAX) return found ?? entity;
    const [node] = parseFragment(entity).childNodes;
    const text = node !== undefined && "value" in node ? node.value : entity;
    known.set(entity, text);
    return text;
  };
  return (text: string) =>
    text.includes("&")
      ? text.replace(/&(?:#x([\da-f]{1,6})|#(\d{1,7})|[a-z][\da-z]{1,31});?/gi, lookUp)
      : text;
};

/**
 * Goes through the tags and the text of a mail once. It does not build the tree an HTML parser
 * does: a mail can be made so that this takes minutes, and every chat runs on the same thread.
 */
const readMail = (html: string, { onText, onStart, onEnd }: MailReader) => {
  const decode = makeDecoder();
  let at = 0;
  const skipPast = (end: string, from: number) => {
    const found = html.indexOf(end, from);
    at = found === -1 ? html.length : found + end.length;
  };
  const readAttributes = () => {
    const attributes = new Map<string, string>();
    for (;;) {
      ATTRIBUTE.lastIndex = at;
      const match = ATTRIBUTE.exec(html);
      if (match === null) break;
      at = ATTRIBUTE.lastIndex;
      const name = match[1]!.toLowerCase();
      if (ATTRIBUTES.has(name) && !attributes.has(name)) {
        attributes.set(name, decode(match[2] ?? match[3] ?? match[4] ?? ""));
      }
    }
    skipPast(">", at);
    return attributes;
  };
  while (at < html.length) {
    const open = html.indexOf("<", at);
    if (open !== at) onText(decode(html.slice(at, open === -1 ? html.length : open)));
    if (open === -1) return;
    TAG.lastIndex = open;
    const tag = TAG.exec(html);
    if (tag !== null) {
      at = TAG.lastIndex;
      const name = tag[2]!.toLowerCase();
      if (tag[1] === "/") {
        skipPast(">", at);
        onEnd(name);
        continue;
      }
      const attributes = readAttributes();
      if (RAW.has(name)) {
        const end = new RegExp(`</${name}`, "gi");
        end.lastIndex = at;
        at = end.exec(html)?.index ?? html.length;
      } else {
        onStart(name, attributes);
      }
    } else if (html.startsWith("<!--", open)) {
      skipPast("-->", open + 2);
    } else if (/[!?/]/.test(html.charAt(open + 1))) {
      skipPast(">", open + 1);
    } else {
      onText("<");
      at = open + 1;
    }
  }
};

/** The words of an HTML mail, line by line, with where its links go and what it quotes marked. */
export const htmlToText = (html: string): string => {
  const lines: Array<string> = [];
  let line = "";
  /** Nothing is on the line yet, or it ends in a space. */
  let isSpaced = true;
  let hasWords = false;
  /** Line breaks since the last words, and how many the next words need. */
  let breaks = 0;
  let owed = 0;
  let quotes = 0;
  /** The fewest quotes around anything since the last words, which a blank line there belongs to. */
  let outerQuotes = 0;
  let preformatted = 0;
  /** The next words go right after the mark of their list item, whatever they are in. */
  let isListed = false;
  let link: { readonly href: string; label: string } | null = null;
  /** The open elements from one readers do not see inwards. */
  let hidden: Array<string> = [];

  const breakLine = () => {
    // Nothing at the top, and one blank line at most.
    if (!hasWords || breaks > 1) return;
    const marks = Math.min(breaks === 0 ? quotes : outerQuotes, QUOTE_MARKS_MAX);
    lines.push(`${"> ".repeat(marks)}${line}`.trimEnd());
    line = "";
    isSpaced = true;
    breaks += 1;
  };
  /** What follows starts on a new line, or after a blank one. */
  const owe = (count: number) => {
    owed = Math.max(owed, count);
  };
  const payOwed = () => {
    while (hasWords && breaks < owed) breakLine();
    owed = 0;
  };
  const write = (text: string) => {
    const startsLine = isSpaced || (owed > breaks && !isListed);
    const shown = startsLine && preformatted === 0 ? text.trimStart() : text;
    if (shown === "") return;
    if (isListed) owed = 0;
    isListed = false;
    payOwed();
    line += shown;
    if (link !== null) link.label += shown;
    isSpaced = /\s/.test(shown.charAt(shown.length - 1));
    hasWords = true;
    breaks = 0;
    outerQuotes = quotes;
  };
  const setQuotes = (count: number) => {
    if (breaks === 0) breakLine();
    owe(1);
    quotes = Math.max(0, count);
    outerQuotes = Math.min(outerQuotes, quotes);
  };
  const endLink = () => {
    if (link === null) return;
    const { href, label } = link;
    link = null;
    if (label.trim() === "" || !/^https?:/i.test(href) || label.includes(href)) return;
    write(href.length > LINK_MAX_CHARS ? " (link too long to show)" : ` (${href})`);
  };
  /** Follows what is inside a hidden element, and says whether what starts now still is. */
  const isStillHidden = (name: string) => {
    if (hidden.length === 0) return false;
    if (ENDS_ITSELF.has(name) && hidden.at(-1) === name) hidden.pop();
    if (hidden.length === 0) return false;
    if (!VOID.has(name)) hidden.push(name);
    return true;
  };
  const onText = (raw: string) => {
    if (hidden.length > 0) return;
    const text = raw.replace(INVISIBLE, "");
    if (preformatted === 0) {
      write(text.replace(/\s+/g, " "));
      return;
    }
    for (const [index, part] of text.split(/\r\n?|\n/).entries()) {
      if (index > 0) {
        payOwed();
        breakLine();
      }
      write(part);
    }
  };
  const onStart = (name: string, attributes: ReadonlyMap<string, string>) => {
    if (isStillHidden(name)) return;
    if (/display\s*:\s*none/i.test(attributes.get("style") ?? "")) {
      if (!VOID.has(name)) hidden = [name];
      return;
    }
    if (name === "br") {
      payOwed();
      breakLine();
    } else if (name === "img") {
      // One that came with the mail is worth knowing about even if the sender did not name it.
      const sent = /^\s*cid:/i.test(attributes.get("src") ?? "") ? "picture" : "";
      const alt = attributes.get("alt")?.trim() || sent;
      if (alt !== "") write(`[${alt}]`);
    } else if (name === "blockquote") {
      setQuotes(quotes + 1);
    } else if (name === "a") {
      endLink();
      link = { href: attributes.get("href")?.trim() ?? "", label: "" };
    } else if (name === "td" || name === "th") {
      if (isSpaced) return;
      line += "  ";
      isSpaced = true;
    } else {
      owe(PARAGRAPH.has(name) ? 2 : LINE.has(name) ? 1 : 0);
      if (name === "pre") preformatted += 1;
      if (name === "li") {
        write("- ");
        isListed = true;
      }
    }
  };
  const onEnd = (name: string) => {
    if (hidden.length > 0) {
      // One that is not in there belongs to an element around it, which ends the hidden one too.
      hidden.length = Math.max(0, hidden.lastIndexOf(name));
      return;
    }
    if (name === "blockquote") setQuotes(quotes - 1);
    else if (name === "a") endLink();
    else owe(PARAGRAPH.has(name) ? 2 : LINE.has(name) ? 1 : 0);
    if (name === "pre") preformatted = Math.max(0, preformatted - 1);
    if (name === "li") isListed = false;
  };

  readMail(html.slice(0, HTML_MAX_CHARS), { onText, onStart, onEnd });
  endLink();
  if (breaks === 0) breakLine();
  if (html.length > HTML_MAX_CHARS) lines.push("", "[The rest is in Gmail.]");
  return lines.join("\n").trim();
};
