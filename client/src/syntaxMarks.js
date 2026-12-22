import { Extension } from "@tiptap/core";
import { Plugin, PluginKey } from "@tiptap/pm/state";
import { Decoration, DecorationSet } from "@tiptap/pm/view";

const syntaxKey = new PluginKey("syntaxMarks");

// Draws underlines without changing the note's content
export const SyntaxMarks = Extension.create({
  name: "syntaxMarks",
  addProseMirrorPlugins() {
    return [
      new Plugin({
        key: syntaxKey,
        state: {
          init: () => DecorationSet.empty,
          apply(tr, set) {
            const marks = tr.getMeta(syntaxKey);
            if (marks) return DecorationSet.create(tr.doc, marks);
            return set.map(tr.mapping, tr.doc); // keep marks on the right text while typing
          },
        },
        props: {
          decorations: (state) => syntaxKey.getState(state),
        },
      }),
    ];
  },
});

// results: one entry per code block, { pos, code, errors }.
// Returns a flat list of errors for the summary under the editor.
export function applySyntaxMarks(editor, results) {
  const decorations = [];
  const summary = [];

  results.forEach((r, index) => {
    const start = r.pos + 1; // first character inside the block
    const end = start + r.code.length;

    for (const e of r.errors) {
      let from = Math.min(start + e.from, end);
      let to = Math.min(start + e.to, end);
      if (to <= from) {
        if (from < end) to = from + 1;
        else {
          from = end - 1;
          to = end;
        }
      }
      if (from < start || to <= from) continue;

      decorations.push(
        Decoration.inline(from, to, { class: "syntax-error", title: e.message })
      );
      summary.push({ block: index + 1, line: e.line, message: e.message });
    }
  });

  editor.view.dispatch(
    editor.state.tr.setMeta(syntaxKey, decorations).setMeta("addToHistory", false)
  );
  return summary;
}