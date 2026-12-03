(function (root, factory) {
  const api = factory();
  if (typeof module === "object" && module.exports) module.exports = api;
  else root.PnlAdmin = api;
})(typeof globalThis !== "undefined" ? globalThis : this, function () {
  const ADMIN_EMAILS = [
    "maz.hagemrad@ufcgym.com.au",
    "maz@pp5holdings.com.au"
  ];

  function isPnlAdmin(email) {
    const address = String(email || "").trim().toLowerCase();
    return ADMIN_EMAILS.includes(address);
  }

  return { ADMIN_EMAILS, isPnlAdmin };
});
