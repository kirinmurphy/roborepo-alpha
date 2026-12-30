// Split at value boundaries, not physical lines. Brackets and table-looking lines inside quoted
// strings are data; comments cannot open or close an array. Refuse incomplete values before a
// caller writes anything. This is a lexical boundary check, not a general TOML schema validator.
export function tomlStatements(lines) {
  const entries = [];
  let entry = null;
  let quote = null;
  const brackets = [];
  for (const line of lines) {
    entry ??= { key: tomlKey(line), lines: [] };
    entry.lines.push(line);
    for (let i = 0; i < line.length; i += 1) {
      const ch = line[i];
      if (quote) {
        if (ch === "\\" && quote[0] === '"') { i += 1; continue; }
        if (line.startsWith(quote, i)) {
          const delimiter = quote;
          i += delimiter.length - 1;
          // A multiline closing delimiter may include one or two final quote characters.
          if (delimiter.length === 3) while (line[i + 1] === delimiter[0]) i += 1;
          quote = null;
        }
      } else if (ch === "#") break;
      else if (ch === '"' || ch === "'") {
        quote = line.startsWith(ch.repeat(3), i) ? ch.repeat(3) : ch;
        i += quote.length - 1;
      } else if (ch === "[" || ch === "{") brackets.push(ch);
      else if (ch === "]" || ch === "}") {
        if (brackets.pop() !== (ch === "]" ? "[" : "{")) throw new Error("unbalanced TOML value");
      }
    }
    if (quote?.length === 1) throw new Error("unterminated TOML value");
    if (!quote && brackets.length === 0) { entries.push(entry); entry = null; }
  }
  if (entry) throw new Error("unterminated TOML value");
  return entries;
}

function tomlKey(line) {
  const match = line.match(/^\s*([A-Za-z0-9_.-]+|"[^"]+"|'[^']+')\s*=/);
  return match?.[1] ?? null;
}
