import { describe, expect, it } from "vitest";
import {
  CLOSURE_DAYS,
  closureDeletesAt,
  closureDue,
  closureRequestedAt,
  isExportFile,
  poundsCell,
  toCsv,
} from "@/domain/account";

const D = 86_400_000;

describe("closing a workspace", () => {
  const asked = new Date("2026-10-21T09:00:00Z");
  it("closes CLOSURE_DAYS after the request, not before", () => {
    expect(closureDeletesAt(asked)).toEqual(new Date(asked.getTime() + CLOSURE_DAYS * D));
    expect(closureDue(asked, new Date(asked.getTime() + 29 * D))).toBe(false);
    expect(closureDue(asked, new Date(asked.getTime() + 30 * D))).toBe(true);
    expect(closureDue(null, new Date(asked.getTime() + 300 * D))).toBe(false);
  });
  it("reads the request from settings and ignores anything malformed", () => {
    expect(closureRequestedAt({ closure_requested_at: asked.toISOString() })).toEqual(asked);
    expect(closureRequestedAt({ closure_requested_at: "soon" })).toBeNull();
    expect(closureRequestedAt({ closure_requested_at: 5 })).toBeNull();
    expect(closureRequestedAt(null)).toBeNull();
  });
});

describe("data export CSV", () => {
  it("quotes commas, quotes and newlines, and leaves empty cells for nulls", () => {
    expect(
      toCsv(
        ["a", "b"],
        [
          ["x, y", 'say "hi"'],
          [null, 3],
        ],
      ),
    ).toBe('a,b\r\n"x, y","say ""hi"""\r\n,3\r\n');
    expect(toCsv(["a"], [["two\nlines"]])).toBe('a\r\n"two\nlines"\r\n');
  });
  it("stops a spreadsheet running a cell as a formula", () => {
    expect(toCsv(["t"], [["=HYPERLINK(1)"], ["+44"], ["@x"], ["-1"]])).toBe(
      "t\r\n'=HYPERLINK(1)\r\n'+44\r\n'@x\r\n'-1\r\n",
    );
    expect(toCsv(["n"], [[-5]])).toBe("n\r\n-5\r\n");
  });
  it("writes pence as pounds and knows its files", () => {
    expect(poundsCell(1250)).toBe("12.50");
    expect(poundsCell("99")).toBe("0.99");
    expect(poundsCell(null)).toBe("");
    expect(isExportFile("sales")).toBe(true);
    expect(isExportFile("users")).toBe(false);
  });
});
