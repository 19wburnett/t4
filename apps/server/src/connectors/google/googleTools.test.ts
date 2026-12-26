import { describe, expect, it } from "@effect/vitest";

import { answerHeaders, buildRawMessage, headerLine } from "./googleTools.ts";

describe("buildRawMessage", () => {
  it("encodes a non-ASCII subject and name, and keeps the body as UTF-8", () => {
    const raw = Buffer.from(
      buildRawMessage({
        to: ["a@x.test", 'José Ruiz <jose@x.test>, "Fox, Dana" <dana@x.test>'],
        cc: ["b@x.test"],
        subject: "Café plan",
        body: "Hola 👋",
      }),
      "base64url",
    ).toString("utf8");
    expect(raw).toBe(
      [
        "To: a@x.test,",
        ` =?UTF-8?B?${Buffer.from("José Ruiz").toString("base64")}?= <jose@x.test>,`,
        ' "Fox, Dana" <dana@x.test>',
        "Cc: b@x.test",
        `Subject: =?UTF-8?B?${Buffer.from("Café plan").toString("base64")}?=`,
        "MIME-Version: 1.0",
        "Content-Type: text/plain; charset=UTF-8",
        "Content-Transfer-Encoding: 8bit",
        "",
        "Hola 👋",
      ].join("\r\n"),
    );
  });
});

describe("an answer", () => {
  it("names the message it answers, so every mail program shows it in the conversation", () => {
    const raw = Buffer.from(
      buildRawMessage({
        to: ["a@x.test"],
        subject: "Re: Plans",
        body: "Thanks",
        ...answerHeaders([
          { name: "Message-Id", value: "<2@x.test>" },
          { name: "References", value: "<0@x.test>\r\n <1@x.test>" },
        ]),
      }),
      "base64url",
    ).toString("utf8");
    expect(raw).toContain(
      "In-Reply-To: <2@x.test>\r\nReferences: <0@x.test>\r\n <1@x.test>\r\n <2@x.test>\r\n",
    );
    expect(answerHeaders([])).toEqual({});
  });
});

describe("a line break in a header", () => {
  it("cannot add a recipient nobody sees", () => {
    const raw = Buffer.from(
      buildRawMessage({
        to: ["a@x.test\r\nBcc: b@x.test"],
        subject: "Hi\r\nBcc: c@x.test",
        body: "Body",
      }),
      "base64url",
    ).toString("utf8");
    expect(raw.split("\r\n").filter((line) => /^bcc:/i.test(line))).toEqual([]);
    // Shown as dana@example.com, sent to someone else.
    expect(headerLine("\u202emoc.elpmaxe@anad\u202c")).toBe("moc.elpmaxe@anad");
  });
});
