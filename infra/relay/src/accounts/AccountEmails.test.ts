import { describe, expect, it } from "@effect/vitest";

import { deletionNotice } from "./AccountEmails.ts";

describe("deletion notice", () => {
  const notice = deletionNotice({ from: "noreply@mail.b4sed.io", to: "person@example.com" });

  it("names B4SED Code and carries no upstream name, address or link", () => {
    expect(notice.from.name).toBe("B4SED Code");
    expect(notice.subject).toBe("Your B4SED Code account has been deleted");
    expect("replyTo" in notice).toBe(false);
    for (const body of [notice.subject, notice.text, notice.html]) {
      expect(body).not.toMatch(/\bT3\b|t3\.codes|t3\.tools|\.t3\b/);
    }
  });

  it("points people at the fork's data folder", () => {
    expect(notice.text).toContain(".b4sed folder");
    expect(notice.html).toContain(">.b4sed</span>");
  });
});
