const KEY_VARIABLES = new Set(["ANTHROPIC_API_KEYS", "ANTHROPIC_API_KEY"]);

const unquote = (value: string) => {
  const first = value[0];
  return value.length >= 2 && (first === '"' || first === "'") && value.endsWith(first)
    ? value.slice(1, -1)
    : value;
};

/**
 * The provider keys in a dotenv file, in file order and without repeats: `ANTHROPIC_API_KEYS` is
 * comma-separated in fill order, `ANTHROPIC_API_KEY` is one key. Comments, blank lines, an `export `
 * prefix and surrounding quotes are tolerated; every other variable is ignored.
 */
export const parseEnvKeys = (text: string): ReadonlyArray<string> => {
  const keys: Array<string> = [];
  for (const raw of text.split(/\r?\n/)) {
    const line = raw.trim().replace(/^export\s+/, "");
    if (line === "" || line.startsWith("#")) continue;
    const equals = line.indexOf("=");
    if (equals < 0 || !KEY_VARIABLES.has(line.slice(0, equals).trim())) continue;
    for (const part of unquote(line.slice(equals + 1).trim()).split(",")) {
      const key = unquote(part.trim()).trim();
      if (key !== "" && !keys.includes(key)) keys.push(key);
    }
  }
  return keys;
};
