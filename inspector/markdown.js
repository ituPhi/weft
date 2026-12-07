import { Lexer } from "./marked.js";

// Source entries are untrusted. Use the lexer for Markdown structure only;
// every source string becomes a text node, never HTML or a request for media.
function el(tag, ...children) {
  const node = document.createElement(tag);
  node.append(...children);
  return node;
}

// Fold only the explicit session/entry citation convention, not arbitrary
// bracketed prose. Keep nested report links and commit IDs with the reference.
const sourceNote =
  /\s+\[((?:Same session|Session `[^`\n]+`)\s*\/\s*entr(?:y|ies)\s+`[^`\n]+`(?:,\s*`[^`\n]+`)*(?:;\s*(?:commits?\s+`[^`\n]+`(?:,\s*`[^`\n]+`)*|\[[^\]\n]+\]\([^()\n]+\)))*)\]\s*$/i;

function prose(token) {
  const match = sourceNote.exec(token.text);
  if (!match) return el("p", ...render(token.tokens));
  const group = document.createDocumentFragment();
  const note = el(
    "details",
    el("summary", "Source reference"),
    el("p", ...render(Lexer.lexInline(match[1]))),
  );
  note.className = "source-note";
  group.append(
    el("p", ...render(Lexer.lexInline(token.text.slice(0, match.index)))),
    note,
  );
  return group;
}

function render(tokens) {
  return tokens.map((t) => {
    switch (t.type) {
      case "space":
        return "";
      case "paragraph":
        return prose(t);
      case "text":
        return t.tokens ? prose(t) : t.text;
      case "escape":
        return t.text;
      case "strong":
      case "em":
      case "del":
      case "blockquote":
        return el(t.type, ...render(t.tokens));
      case "heading":
        return el(`h${Math.min(6, 3 + t.depth)}`, ...render(t.tokens));
      case "codespan":
        return el("code", t.text);
      case "code":
        return el("pre", el("code", t.text));
      case "br":
      case "hr":
        return el(t.type);
      case "list": {
        const list = el(t.ordered ? "ol" : "ul");
        if (t.ordered) list.start = t.start;
        for (const item of t.items)
          list.append(el("li", ...render(item.tokens)));
        return list;
      }
      case "checkbox":
        return t.checked ? "☑ " : "☐ ";
      case "link": {
        const label = render(t.tokens);
        // Relative repository paths aren't served by the inspector. Show the
        // destination instead of producing a broken link to the local server.
        if (!/^https?:\/\//i.test(t.href))
          return el("span", ...label, " (", el("code", t.href), ")");
        const anchor = el("a", ...label);
        anchor.href = t.href;
        anchor.target = "_blank";
        anchor.rel = "noopener noreferrer";
        return anchor;
      }
      case "table": {
        const row = (tag, cells) =>
          el("tr", ...cells.map((c) => el(tag, ...render(c.tokens))));
        return el(
          "div",
          el(
            "table",
            el("thead", row("th", t.header)),
            el("tbody", ...t.rows.map((cells) => row("td", cells))),
          ),
        );
      }
      default:
        return t.raw; // Includes raw HTML and image syntax: inert, but not lost.
    }
  });
}

export function markdown(text) {
  const body = el("div");
  body.className = "source-markdown";
  try {
    body.append(...render(Lexer.lex(text)));
  } catch {
    body.append(el("pre", text)); // Unusual or clipped input is still readable.
  }
  return body;
}
