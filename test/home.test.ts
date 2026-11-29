import assert from "node:assert/strict";
import { test } from "node:test";
import { abstractHome, concreteHome, hasForeignHome, hasHomeToken, HOME_TOKEN, usableHome } from "../src/home.ts";

const enc = (s: string): Uint8Array => new Uint8Array(Buffer.from(s, "utf8"));
const dec = (b: Uint8Array | undefined): string => Buffer.from(b ?? []).toString("utf8");

test("abstractHome swaps the home for the placeholder and concreteHome swaps it back for another home", () => {
  const text = "a /Users/bob/.pi/x, b=/Users/bob\nc \"/Users/bob/bin\" d (/Users/bob).\n";
  const stored = dec(abstractHome(enc(text), "/Users/bob"));
  assert.equal(stored, text.replaceAll("/Users/bob", HOME_TOKEN));
  assert.equal(dec(concreteHome(enc(stored), "/home/alice")), text.replaceAll("/Users/bob", "/home/alice"));
  assert.equal(dec(concreteHome(enc(stored), "/Users/bob")), text);
});

test("only a whole home path is replaced, never a longer name or a path that merely contains it", () => {
  const keep = [
    "/Users/bobby/x",
    "/Users/bob-2/x",
    "/Users/bob.old/x",
    "/mnt/Users/bob/x",
    "x/Users/bob/y",
    "~/Users/bob",
    "/Users/bobé/x",
    "/Users/bob\u0301/x",
    "/Users/bob١/x",
    "C:/Users/bob/x",
    "//Users/bob/x",
    "https://host//Users/bob",
  ];
  for (const text of keep) assert.equal(dec(abstractHome(enc(text), "/Users/bob")), text, text);
  // file:/// keeps the slash before the home, and a sentence-ending dot is not part of the name
  assert.equal(dec(abstractHome(enc("file:///Users/bob/x"), "/Users/bob")), `file://${HOME_TOKEN}/x`);
  assert.equal(dec(abstractHome(enc("see /Users/bob."), "/Users/bob")), `see ${HOME_TOKEN}.`);
});

test("a home that is a prefix of a longer non-ASCII name is not matched", () => {
  const text = "/Users/josé/x and /Users/jos/y";
  assert.equal(dec(abstractHome(enc(text), "/Users/jos")), `/Users/josé/x and ${HOME_TOKEN}/y`);
  assert.equal(concreteHome(enc(`${HOME_TOKEN}é/x`), "/home/al"), undefined, "a token glued to a letter is refused on pull");
  assert.equal(concreteHome(enc(`C:${HOME_TOKEN}/x`), "/home/al"), undefined, "so is one after a drive colon");
  assert.equal(hasForeignHome(enc("cd /Users/josé/x")), true);
});

test("a home with regex characters or a trailing slash is matched literally", () => {
  assert.equal(dec(abstractHome(enc("/home/a.b+c/x /home/aXb+c/x"), "/home/a.b+c/")), `${HOME_TOKEN}/x /home/aXb+c/x`);
  assert.equal(dec(concreteHome(enc(`${HOME_TOKEN}/x`), "/home/$&/")), "/home/$&/x");
});

test("concreteHome refuses what would not push back as the same bytes", () => {
  // the receiving home already written out, or the token inside a longer name
  const refused = [
    "path /Users/carol/x",
    `A${HOME_TOKEN}/x`,
    `${HOME_TOKEN}.foo`,
    `${HOME_TOKEN}-x`,
    `${HOME_TOKEN}/x and /Users/carol/y`,
  ];
  for (const text of refused) assert.equal(concreteHome(enc(text), "/Users/carol"), undefined, text);
  // the token with a usable boundary, and text with a different home, are fine
  assert.equal(dec(concreteHome(enc(`${HOME_TOKEN}/x ${HOME_TOKEN}.`), "/Users/carol")), "/Users/carol/x /Users/carol.");
  assert.equal(dec(concreteHome(enc("path /home/mikey/x"), "/Users/carol")), "path /home/mikey/x");
  // a stored form that does survive: pull then push-side abstraction gives the stored bytes back
  for (const text of [`a ${HOME_TOKEN}/b`, `"${HOME_TOKEN}"`, `x=${HOME_TOKEN}`, "no home at all"]) {
    for (const home of ["/Users/carol", "/home/a.b"]) {
      assert.equal(dec(abstractHome(concreteHome(enc(text), home)!, home)), text, `${text} @ ${home}`);
    }
  }
});

test("a home that cannot hold the token refuses a stored token and leaves other text alone", () => {
  for (const home of ["C:\\Users\\bob", "/", "relative"]) {
    assert.equal(usableHome(home), false, home);
    assert.equal(concreteHome(enc(`x ${HOME_TOKEN}`), home), undefined, home);
    assert.equal(dec(concreteHome(enc("x /Users/bob"), home)), "x /Users/bob", home);
  }
  assert.equal(usableHome("/Users/bob"), true);
});

test("bytes that are not UTF-8 text, and unusable homes, come back untouched", () => {
  const binary = new Uint8Array([0xff, 0xfe, ...enc("/Users/bob")]);
  assert.equal(abstractHome(binary, "/Users/bob"), binary);
  const text = enc("/Users/bob/x");
  for (const home of ["/", "", "C:\\Users\\bob", "relative/dir"]) {
    assert.equal(abstractHome(text, home), text, home);
  }
  assert.equal(concreteHome(binary, "/Users/bob"), binary);
  assert.equal(hasHomeToken(binary), false);
  assert.equal(hasForeignHome(binary), false);
});

test("hasHomeToken and hasForeignHome", () => {
  assert.equal(hasHomeToken(enc(`x ${HOME_TOKEN}`)), true);
  assert.equal(hasHomeToken(enc("x")), false);
  assert.equal(hasForeignHome(enc("cd /Users/someone/x")), true);
  assert.equal(hasForeignHome(enc("cd /home/someone")), true);
  assert.equal(hasForeignHome(enc(`cd ${HOME_TOKEN}/x`)), false);
  assert.equal(hasForeignHome(enc("see /usr/local/home/x and /Users/")), false);
});
