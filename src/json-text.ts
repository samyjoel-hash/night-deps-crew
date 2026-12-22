/**
 * The text from the first "{" to the last "}", where a model puts its JSON answer. It is found without a regular
 * expression, so a long answer can never make it slow.
 */
export function jsonObjectIn(text: string): string | undefined {
  const start = text.indexOf("{");
  const end = text.lastIndexOf("}");
  return start >= 0 && end > start ? text.slice(start, end + 1) : undefined;
}
