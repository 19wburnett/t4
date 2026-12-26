import { describe, expect, it } from "@effect/vitest";

import { attachmentParts, type GmailPart, messageHtml, messageText } from "./gmailBody.ts";
import { htmlToText } from "./htmlToText.ts";

const b64 = (text: string) => Buffer.from(text, "utf8").toString("base64url");
const plain = (text: string): GmailPart => ({ mimeType: "text/plain", body: { data: b64(text) } });
const styled = (html: string): GmailPart => ({ mimeType: "text/html", body: { data: b64(html) } });
const together = (kind: string, ...parts: ReadonlyArray<GmailPart>): GmailPart => ({
  mimeType: `multipart/${kind}`,
  parts,
});

describe("messageText", () => {
  it.each<readonly [string, GmailPart, string]>([
    [
      "plain text wins over HTML",
      together("alternative", styled("<p>Hi</p>"), plain("Hi there")),
      "Hi there",
    ],
    [
      "HTML-only mail loses its tags",
      together(
        "mixed",
        together("alternative", styled("<style>p{}</style><p>Q3 &amp; Q4</p><br>Thanks")),
      ),
      "Q3 & Q4\n\nThanks",
    ],
    [
      "text written around a picture is all there",
      together(
        "mixed",
        plain("Before the picture"),
        { mimeType: "image/jpeg", filename: "roof.jpg", body: { attachmentId: "a1" } },
        plain("After the picture"),
      ),
      "Before the picture\n\nAfter the picture",
    ],
    [
      "an empty plain part does not hide the styled one",
      together("alternative", plain(" \r\n"), styled("<p>The gate code is 4711.</p>")),
      "The gate code is 4711.",
    ],
    [
      "nor does one that only says where to read on",
      together(
        "alternative",
        plain("Open this in your browser: https://x.test/1"),
        styled(`<p>${"The bid is due on Friday. ".repeat(20)}</p>`),
      ),
      "The bid is due on Friday. ".repeat(20).trim(),
    ],
    [
      "a text file that came along is not the message",
      together("mixed", { ...plain("site,date"), filename: "visits.csv" }, styled("<p>Hello</p>")),
      "Hello",
    ],
    [
      "a character set Gmail left alone",
      {
        mimeType: "text/plain",
        headers: [{ name: "Content-Type", value: 'text/plain; charset="iso-8859-1"' }],
        body: { data: Buffer.from([0x43, 0x61, 0x66, 0xe9]).toString("base64url") },
      },
      "Café",
    ],
    ["no body at all", together("mixed"), ""],
  ])("%s", (_name, payload, expected) => {
    expect(messageText(payload)).toBe(expected);
  });
});

describe("htmlToText", () => {
  it("reads a mail made to stall whoever reads it", () => {
    const many = 200_000;
    expect(htmlToText(`${"<div>".repeat(many)}Hi`)).toBe("Hi");
    expect(htmlToText(`<pre>${" ".repeat(many)}x</pre>`).trim()).toBe("x");
    expect(htmlToText("<tr><td>Roof</td></tr>".repeat(many / 10)).split("\n")).toHaveLength(
      many / 10,
    );
    expect(htmlToText(`<p ${Array.from({ length: many }, (_, i) => `a${i}`).join(" ")}>Hi`)).toBe(
      "Hi",
    );
  });

  it("understands sloppy markup", () => {
    expect(
      htmlToText(
        [
          "<!--[if mso]><p>Outlook only</p><![endif]--><style>p{color:red}</style>",
          '<table><tr><td style="display:none">Hidden<td>Total<td>&pound;2,400 &#8211; caf&eacute;</table>',
          '<a style="mso-hide:all" href="https://sign.example.test/?a=1&amp;b=2">Sign the contract</a>',
          `<br>2 < 3 <a href=https://x.test/${"a".repeat(3_000)}>Tracked</a>`,
        ].join(""),
      ),
    ).toBe(
      [
        "Total  £2,400 – café",
        "Sign the contract (https://sign.example.test/?a=1&b=2)",
        "2 < 3 Tracked (link too long to show)",
      ].join("\n"),
    );
  });

  it("keeps lines, lists, where links go and what is quoted, and drops what readers never see", () => {
    expect(
      htmlToText(
        [
          '<div style="display:none">Preview text</div>',
          "<div>Hi Ana,</div><div><br></div>",
          '<div>The plans are <a href="https://bids.example.test/1042">here</a>.</div>',
          '<div><img src="cid:roof@x"><img src="https://track.example.test/open.gif"></div>',
          "<ul><li>Roof</li><li>Gutters</li></ul>",
          "<table><tr><td>Due</td><td>January 15</td></tr></table>",
          '<div class="gmail_quote"><div>On Thu, Ana wrote:</div>',
          "<blockquote><div>Can you send them?</div><div><br></div><div>Ana</div></blockquote></div>",
        ].join("\n"),
      ),
    ).toBe(
      [
        "Hi Ana,",
        "",
        "The plans are here (https://bids.example.test/1042).",
        "[picture]",
        "- Roof",
        "- Gutters",
        "Due  January 15",
        "On Thu, Ana wrote:",
        "> Can you send them?",
        ">",
        "> Ana",
      ].join("\n"),
    );
  });
});

describe("messageHtml", () => {
  it("shows plain parts next to styled ones, and nothing for a message without styling", () => {
    expect(messageHtml(together("mixed", styled("<b>Hi</b>"), plain("1 < 2")))).toBe(
      '<b>Hi</b>\n<div style="white-space:pre-wrap">1 &#60; 2</div>',
    );
    expect(messageHtml(plain("Hi"))).toBeNull();
  });
});

describe("attachmentParts", () => {
  it("finds files however deep they are, and a forwarded email as one of them", () => {
    const plans = { partId: "1", filename: "plans.pdf", body: { attachmentId: "a1" } };
    const forwarded = {
      partId: "2",
      mimeType: "message/rfc822",
      filename: "Original.eml",
      body: { attachmentId: "a2" },
      parts: [{ partId: "2.1", filename: "inside.pdf", body: { attachmentId: "a3" } }],
    };
    expect(
      attachmentParts(together("mixed", together("related", styled("Hi"), plans), forwarded)),
    ).toEqual([plans, forwarded]);
  });

  it("finds what programs put there without a name, but not the same text once more", () => {
    const inline = (mimeType: string, filename = ""): GmailPart => ({
      mimeType,
      filename,
      body: { data: b64("BEGIN") },
    });
    const invitation = inline("text/calendar");
    const report = inline("message/delivery-status");
    const watch = inline("text/watch-html");
    expect(
      attachmentParts(
        together("mixed", together("alternative", plain("Hi"), watch, invitation), report),
      ),
    ).toEqual([invitation, report]);
    const named = inline("application/ics", "invite.ics");
    expect(
      attachmentParts(together("mixed", together("alternative", plain("Hi"), invitation), named)),
    ).toEqual([named]);
  });
});
