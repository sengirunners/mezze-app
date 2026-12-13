export const PASSKEY_MARKER = "[z3:passkey-unavailable]";

// Runs in each browser-tab frame's page world. A conditional (autofill) request is not the person
// asking to sign in, so only a direct request logs the marker. Nothing here may stop the request.
export const PASSKEY_PAGE_SCRIPT = `(() => {
  const credentials = navigator.credentials;
  if (!credentials || credentials.__z3PasskeyNotice) return;
  Object.defineProperty(credentials, "__z3PasskeyNotice", { value: true });
  let info = () => {};
  try { info = console.info.bind(console); } catch {}
  for (const name of ["get", "create"]) {
    const original = credentials[name].bind(credentials);
    credentials[name] = (options) => {
      try {
        if (options && options.publicKey && options.mediation !== "conditional") {
          info(${JSON.stringify(PASSKEY_MARKER)});
        }
      } catch {}
      return original(options);
    };
  }
})();`;
