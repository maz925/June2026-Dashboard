const test = require("node:test");
const assert = require("node:assert/strict");
const {
  parseAllowlist,
  isAllowedGoogleIdentity,
  signInNote,
  signInError
} = require("../google-allowlist.js");

const domains = "ufcgym.com.au, pp5holdings.com.au, larcoholdings.com.au";

test("a comma-separated domain list is trimmed and lowercased", () => {
  assert.deepEqual(parseAllowlist(" UFCGYM.com.au,  pp5holdings.com.au ,,larcoholdings.com.au "), [
    "ufcgym.com.au",
    "pp5holdings.com.au",
    "larcoholdings.com.au"
  ]);
});

test("a single domain and an empty value keep the previous behaviour", () => {
  assert.equal(isAllowedGoogleIdentity(
    { hd: "ufcgym.com.au", email: "owner@ufcgym.com.au", email_verified: true },
    { domains: "ufcgym.com.au", emails: "" }
  ), true);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "gmail.com", email: "someone@gmail.com" },
    { domains: "", emails: "" }
  ), true);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "gmail.com", email: "someone@gmail.com" },
    { domains: "   ", emails: "" }
  ), true);
});

test("hd or the verified email domain must match an entry exactly", () => {
  assert.equal(isAllowedGoogleIdentity(
    { hd: "PP5Holdings.com.au", email: "a@pp5holdings.com.au" },
    { domains }
  ), true);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "", email: "owner@larcoholdings.com.au" },
    { domains }
  ), true);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "gmail.com", email: "owner@gmail.com" },
    { domains }
  ), false);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "evilufcgym.com.au", email: "a@evilufcgym.com.au" },
    { domains: "ufcgym.com.au" }
  ), false);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "staff.ufcgym.com.au", email: "a@staff.ufcgym.com.au" },
    { domains: "ufcgym.com.au" }
  ), false);
});

test("GOOGLE_ALLOWED_EMAILS allows an exact address and nothing similar", () => {
  const emails = " Person@gmail.com , other@gmail.com ";
  assert.equal(isAllowedGoogleIdentity(
    { hd: "gmail.com", email: "person@gmail.com" },
    { domains: "", emails }
  ), true);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "gmail.com", email: "person+tag@gmail.com" },
    { domains: "", emails }
  ), false);
  assert.equal(isAllowedGoogleIdentity(
    { hd: "gmail.com", email: "person@gmail.com" },
    { domains, emails }
  ), true);
});

test("sign-in text names every domain and keeps a single domain readable", () => {
  assert.equal(signInNote("", ""), "Use your authorised Google account.");
  assert.equal(signInNote("ufcgym.com.au", ""), "Use your ufcgym.com.au Google account.");
  assert.equal(
    signInNote(domains, ""),
    "Use a Google account at ufcgym.com.au, pp5holdings.com.au, or larcoholdings.com.au."
  );
  assert.match(signInError(domains, "person@gmail.com"), /invited email address/i);
  assert.match(signInNote("", "person@gmail.com"), /invited Google account/i);
});
