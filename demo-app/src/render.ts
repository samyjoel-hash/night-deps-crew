import marked from "marked";

/** Renders a comment's Markdown. Raw HTML from the author is escaped, never passed through. */
export function renderComment(body: string): string {
  return marked(body, { gfm: true, breaks: true, sanitize: true }).trim();
}
