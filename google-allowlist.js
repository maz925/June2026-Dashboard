(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.GoogleAllowlist = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  function parseAllowlist(value) {
    const parts = Array.isArray(value) ? value : String(value || "").split(",");
    return [...new Set(parts.map((entry) => String(entry).trim().toLowerCase()).filter(Boolean))];
  }

  function emailDomain(email) {
    const address = String(email || "").trim().toLowerCase();
    const at = address.lastIndexOf("@");
    if (at < 0 || at === address.length - 1) return "";
    return address.slice(at + 1);
  }

  function isAllowedGoogleIdentity(profile, allowlist) {
    const domains = parseAllowlist(allowlist?.domains);
    const emails = parseAllowlist(allowlist?.emails);
    if (!domains.length && !emails.length) return true;
    const address = String(profile?.email || "").trim().toLowerCase();
    const hostedDomain = String(profile?.hd || "").trim().toLowerCase();
    const domain = emailDomain(address);
    if (address && emails.includes(address)) return true;
    if (hostedDomain && domains.includes(hostedDomain)) return true;
    if (domain && domains.includes(domain)) return true;
    return false;
  }

  function joinList(values) {
    if (values.length <= 1) return values[0] || "";
    if (values.length === 2) return `${values[0]} or ${values[1]}`;
    return `${values.slice(0, -1).join(", ")}, or ${values[values.length - 1]}`;
  }

  function signInNote(domains, emails) {
    const domainList = parseAllowlist(domains);
    const emailList = parseAllowlist(emails);
    if (!domainList.length && !emailList.length) return "Use your authorised Google account.";
    if (!domainList.length) return "Use an invited Google account.";
    const domainText = domainList.length === 1
      ? `Use your ${domainList[0]} Google account.`
      : `Use a Google account at ${joinList(domainList)}.`;
    return emailList.length ? `${domainText} An invited email address can also sign in.` : domainText;
  }

  function signInError(domains, emails) {
    const domainList = parseAllowlist(domains);
    const emailList = parseAllowlist(emails);
    if (!domainList.length && !emailList.length) return "That Google account is not authorised.";
    if (!domainList.length) return "That Google account is not an invited address.";
    const domainText = domainList.length === 1
      ? `Please sign in with a ${domainList[0]} Google account.`
      : `Please sign in with a Google account at ${joinList(domainList)}.`;
    return emailList.length ? `${domainText} An invited email address can also sign in.` : domainText;
  }

  return {
    parseAllowlist,
    emailDomain,
    isAllowedGoogleIdentity,
    signInNote,
    signInError
  };
});
