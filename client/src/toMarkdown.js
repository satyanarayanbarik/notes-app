// Turns a note's TipTap JSON into Markdown and downloads it

const escapeText = (t) => t.replace(/[\\`*_[\]<~]/g, "\\$&");

// Stops normal text at the start of a line from becoming a heading, list or quote
const escapeLineStarts = (s) =>
  s
    .replace(/^(\s*)([#>+=-])/gm, "$1\\$2")
    .replace(/^(\s*\d+)([.)])(?=\s)/gm, "$1\\$2");

const longestBackticks = (s) =>
  Math.max(0, ...(s.match(/`+/g) || []).map((run) => run.length));

function codeSpan(text) {
  const fence = "`".repeat(longestBackticks(text) + 1);
  const pad = text.startsWith("`") || text.endsWith("`") ? " " : "";
  return fence + pad + text + pad + fence;
}

const MARKS = {
  bold: () => ["**", "**"],
  italic: () => ["*", "*"],
  strike: () => ["~~", "~~"],
  link: (m) => ["[", `](<${m.attrs.href}>)`],
};

const sameMark = (a, b) => a.type === b.type && a.attrs?.href === b.attrs?.href;

function inline(nodes = []) {
  let out = "";
  const open = [];

  // Markdown breaks on "**word **", so trailing spaces move outside the marks
  const closeFrom = (index) => {
    if (open.length <= index) return;
    const space = out.match(/\s*$/)[0];
    out = out.slice(0, out.length - space.length);
    while (open.length > index) out += MARKS[open[open.length - 1].type](open.pop())[1];
    out += space;
  };

  for (const node of nodes) {
    if (node.type === "hardBreak") {
      closeFrom(0);
      out += "\\\n";
      continue;
    }
    if (node.type !== "text") continue;

    const marks = (node.marks || []).filter((m) => MARKS[m.type]);
    const stale = open.findIndex((o) => !marks.some((m) => sameMark(o, m)));
    if (stale !== -1) closeFrom(stale);

    const isCode = (node.marks || []).some((m) => m.type === "code");
    let text = node.text;
    const fresh = marks.filter((m) => !open.some((o) => sameMark(o, m)));
    if (fresh.length) {
      const lead = text.match(/^\s*/)[0];
      out += lead;
      text = text.slice(lead.length);
      if (text) {
        for (const mark of fresh) {
          out += MARKS[mark.type](mark)[0];
          open.push(mark);
        }
      }
    }
    if (text) out += isCode ? codeSpan(text) : escapeText(text);
  }
  closeFrom(0);
  return out;
}

function list(node, ordered) {
  const start = node.attrs?.start ?? 1;
  return (node.content || [])
    .map((item, i) => {
      const marker = ordered ? `${start + i}. ` : "- ";
      const body = (item.content || [])
        .map((child, n) => {
          const nested = child.type === "bulletList" || child.type === "orderedList";
          return (n === 0 ? "" : nested ? "\n" : "\n\n") + block(child);
        })
        .join("");
      return marker + body.replace(/\n(?=.)/g, "\n" + " ".repeat(marker.length));
    })
    .join("\n");
}

function block(node) {
  switch (node.type) {
    case "paragraph":
      return escapeLineStarts(inline(node.content));
    case "heading":
      return "#".repeat(node.attrs.level) + " " + inline(node.content);
    case "bulletList":
      return list(node, false);
    case "orderedList":
      return list(node, true);
    case "blockquote":
      return blocks(node.content)
        .split("\n")
        .map((line) => (line ? `> ${line}` : ">"))
        .join("\n");
    case "horizontalRule":
      return "---";
    case "codeBlock": {
      const code = (node.content || []).map((t) => t.text).join("");
      const fence = "`".repeat(Math.max(3, longestBackticks(code) + 1));
      return `${fence}${node.attrs?.language || ""}\n${code}\n${fence}`;
    }
    case "image":
      return `![${escapeText(node.attrs.alt || "")}](${node.attrs.src})`;
    default:
      return blocks(node.content);
  }
}

const blocks = (nodes = []) => nodes.map(block).filter(Boolean).join("\n\n");

export function noteToMarkdown(note, doc) {
  const header = [
    "---",
    `title: ${JSON.stringify(note.name)}`,
    `created: ${note.createdAt.slice(0, 10)}`,
    "---",
  ].join("\n");
  return `${header}\n\n${blocks(doc.content)}\n`;
}

export const safeFileName = (name) =>
  name.replace(/[/\\:*?"<>|]/g, "-").replace(/^\.+/, "").trim() || "Untitled";

function collectImages(node, found = []) {
  if (node.type === "image") found.push(node);
  (node.content || []).forEach((child) => collectImages(child, found));
  return found;
}

function saveFile(blob, fileName) {
  const url = URL.createObjectURL(blob);
  const link = document.createElement("a");
  link.href = url;
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

// Returns how many images could not be fetched
export async function downloadMarkdown(note, doc) {
  const copy = structuredClone(doc); // links get rewritten, so leave the note alone
  const images = collectImages(copy);
  const sources = [...new Set(images.map((img) => img.attrs.src))];
  const files = new Map();

  await Promise.all(
    sources.map(async (src) => {
      try {
        // "reload" skips the cached copy the editor loaded without CORS headers
        const res = await fetch(src, { cache: "reload" });
        if (!res.ok) throw new Error(`Image request failed: ${res.status}`);
        const name = new URL(src).pathname.split("/").pop();
        files.set(src, { name, data: await res.arrayBuffer() });
      } catch (err) {
        console.error(err); // this image keeps its online link
      }
    })
  );

  for (const img of images) {
    const file = files.get(img.attrs.src);
    if (file) img.attrs.src = `./images/${file.name}`;
  }

  const base = safeFileName(note.name);
  const markdown = noteToMarkdown(note, copy);

  if (files.size === 0) {
    saveFile(new Blob([markdown], { type: "text/markdown;charset=utf-8" }), `${base}.md`);
  } else {
    const { default: JSZip } = await import("jszip");
    const zip = new JSZip();
    zip.file(`${base}.md`, markdown);
    for (const file of files.values()) zip.file(`images/${file.name}`, file.data);
    saveFile(await zip.generateAsync({ type: "blob" }), `${base}.zip`);
  }

  return sources.length - files.size;
}