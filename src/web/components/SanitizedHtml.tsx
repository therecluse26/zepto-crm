import DOMPurify from "dompurify";
import { useMemo } from "react";

/**
 * The only place in the app that puts HTML from outside into the page. See docs/decisions.md D-44.
 *
 * The HTML of an email comes from a stranger. This component keeps a short list of text tags and
 * removes all other tags and attributes: no script, no style, no image, no form, no frame, no event
 * handler. A link keeps only an http, https or mailto address and opens in a new tab.
 * The Content-Security-Policy of the app is the second barrier.
 */
const ALLOWED_TAGS = [
  "a", "b", "blockquote", "br", "code", "div", "em", "h1", "h2", "h3", "h4", "h5", "h6", "hr", "i", "li",
  "ol", "p", "pre", "s", "small", "span", "strong", "sub", "sup", "table", "tbody", "td", "tfoot", "th",
  "thead", "tr", "u", "ul",
]; // prettier-ignore
const ALLOWED_ATTR = ["href", "colspan", "rowspan", "dir", "lang"];

const purifier = DOMPurify(window);
purifier.addHook("afterSanitizeAttributes", (node) => {
  if (node.tagName !== "A") return;
  const href = node.getAttribute("href") ?? "";
  if (!/^(?:https?:\/\/|mailto:)/i.test(href)) {
    node.removeAttribute("href");
    return;
  }
  node.setAttribute("target", "_blank");
  node.setAttribute("rel", "noopener noreferrer nofollow");
});

export function sanitizeHtml(html: string): string {
  return purifier.sanitize(html, {
    ALLOWED_TAGS,
    ALLOWED_ATTR,
    ALLOW_DATA_ATTR: false,
    ALLOW_ARIA_ATTR: false,
    // The text of these tags is removed with the tag.
    FORBID_CONTENTS: ["script", "style", "title", "head", "noscript", "template", "svg", "math"],
  });
}

export function SanitizedHtml({ html, className }: { html: string; className?: string }) {
  const clean = useMemo(() => sanitizeHtml(html), [html]);
  return <div className={`email-html ${className ?? ""}`} dangerouslySetInnerHTML={{ __html: clean }} />;
}
