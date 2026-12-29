import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { checkSyntax } from "./syntax";
import { downloadMarkdown } from "./toMarkdown";
import { SyntaxMarks, applySyntaxMarks } from "./syntaxMarks";
import { useEditor, EditorContent } from "@tiptap/react";
import StarterKit from "@tiptap/starter-kit";
import CodeBlockLowlight from "@tiptap/extension-code-block-lowlight";
import { common, createLowlight } from "lowlight";
import ImageExtension from "@tiptap/extension-image";
//const API = "http://localhost:4000";

// App calls this so a 401 anywhere sends you back to the login screen
let handleUnauthorized = () => {};
function setUnauthorizedHandler(fn) {
  handleUnauthorized = fn;
}

async function api(path, options = {}) {
  const res = await fetch(path, {
    headers: { "Content-Type": "application/json" },
    credentials: "include",
    ...options,
  });

  if (!res.ok) {
    let message = `Request failed: ${res.status}`;
    try {
      const body = await res.json();
      if (body.error) message = body.error;
    } catch {
      // response had no JSON body
    }
    if (res.status === 401 && !path.startsWith("/auth/")) handleUnauthorized();
    throw new Error(message);
  }
  return res.status === 204 ? null : res.json();
}

function parseDate(value) {
  return new Date(value.replace(" ", "T").replace(/\+00$/, "Z"));
}

// Keeps a node if its name matches or something inside it does.
// A matching folder keeps all of its contents.
function filterTree(nodes, query) {
  const q = query.trim().toLowerCase();
  if (!q) return nodes;
  const walk = (list) =>
    list.flatMap((n) => {
      if (n.name.toLowerCase().includes(q)) return [n];
      const kids = walk(n.children);
      return kids.length ? [{ ...n, children: kids }] : [];
    });
  return walk(nodes);
}
function buildTree(flat) {
  const byId = new Map(flat.map((n) => [n.id, { ...n, children: [] }]));
  const roots = [];
  for (const node of byId.values()) {
    const parent = node.parentId ? byId.get(node.parentId) : null;
    if (parent) parent.children.push(node);
    else roots.push(node);
  }
  const sortAll = (list) => {
    list.sort(
      (a, b) =>
        a.position - b.position || a.createdAt.localeCompare(b.createdAt)
    );
    list.forEach((n) => sortAll(n.children));
  };
  sortAll(roots);
  return roots;
}

const iconButton = {
  border: "none",
  background: "transparent",
  cursor: "pointer",
  padding: "0 4px",
  color: "inherit",
};

function TreeItem({ node, depth, selectedId, onSelect, onRename, onDelete, forceOpen }) {
  const [open, setOpen] = useState(true);
  const [hover, setHover] = useState(false);
  const [editing, setEditing] = useState(false);
  const [draft, setDraft] = useState(node.name);
  const cancelled = useRef(false);
  const isFolder = node.type === "folder";
  const isOpen = forceOpen || open;

  function startEdit() {
    setDraft(node.name);
    setEditing(true);
  }

  function finishEdit() {
    setEditing(false);
    const name = draft.trim();
    if (!cancelled.current && name && name !== node.name) {
      onRename(node.id, name);
    }
    cancelled.current = false;
  }

  const icon = isFolder ? (isOpen ? "▾ 📁" : "▸ 📁") : "📄";

  return (
    <div>
      <div
        onClick={() => {
          onSelect(node.id);
          if (isFolder) setOpen(!open);
        }}
        onDoubleClick={startEdit}
        onMouseEnter={() => setHover(true)}
        onMouseLeave={() => setHover(false)}
        style={{
          display: "flex",
          justifyContent: "space-between",
          alignItems: "center",
          padding: `4px 8px 4px ${8 + depth * 16}px`,
          cursor: "pointer",
          background:
            node.id === selectedId ? "rgba(128,128,128,0.25)" : "transparent",
        }}
      >
        {editing ? (
          <span style={{ display: "flex", gap: 4, flex: 1 }}>
            {icon}
            <input
              autoFocus
              value={draft}
              onChange={(e) => setDraft(e.target.value)}
              onFocus={(e) => e.target.select()}
              onClick={(e) => e.stopPropagation()}
              onDoubleClick={(e) => e.stopPropagation()}
              onKeyDown={(e) => {
                if (e.key === "Enter") e.currentTarget.blur();
                if (e.key === "Escape") {
                  cancelled.current = true;
                  e.currentTarget.blur();
                }
              }}
              onBlur={finishEdit}
              style={{ flex: 1, minWidth: 0 }}
            />
          </span>
        ) : (
          <span>
            {icon} {node.name}
          </span>
        )}

        {hover && !editing && (
          <span>
            <button
              title="Rename"
              style={iconButton}
              onClick={(e) => {
                e.stopPropagation();
                startEdit();
              }}
            >
              ✎
            </button>
            <button
              title="Delete"
              style={iconButton}
              onClick={(e) => {
                e.stopPropagation();
                onDelete(node.id);
              }}
            >
              ✕
            </button>
          </span>
        )}
      </div>

      {isFolder &&
        isOpen &&
        node.children.map((child) => (
          <TreeItem
            key={child.id}
            node={child}
            depth={depth + 1}
            selectedId={selectedId}
            onSelect={onSelect}
            onRename={onRename}
            onDelete={onDelete}
            forceOpen={forceOpen}
          />
        ))}
    </div>
  );
}

const lowlight = createLowlight(common);

const LANGUAGES = [
  ["", "Auto-detect"],
  ["javascript", "JavaScript"],
  ["typescript", "TypeScript"],
  ["python", "Python"],
  ["json", "JSON"],
  ["xml", "HTML / XML"],
  ["css", "CSS"],
  ["bash", "Bash"],
  ["sql", "SQL"],
  ["java", "Java"],
  ["cpp", "C / C++"],
  ["go", "Go"],
  ["rust", "Rust"],
];
const PRETTIER = {
  javascript: {
    parser: "babel",
    plugins: () => Promise.all([import("prettier/plugins/babel"), import("prettier/plugins/estree")]),
  },
  typescript: {
    parser: "typescript",
    plugins: () => Promise.all([import("prettier/plugins/typescript"), import("prettier/plugins/estree")]),
  },
  json: {
    parser: "json",
    plugins: () => Promise.all([import("prettier/plugins/babel"), import("prettier/plugins/estree")]),
  },
  css: {
    parser: "css",
    plugins: () => Promise.all([import("prettier/plugins/postcss")]),
  },
  xml: {
    parser: "html",
    plugins: () => Promise.all([import("prettier/plugins/html")]),
  },
};

async function formatCode(code, language) {
  const config = PRETTIER[language];
  if (!config) throw new Error("unsupported");
  const [prettier, plugins] = await Promise.all([
    import("prettier/standalone"),
    config.plugins(),
  ]);
  return prettier.format(code, { parser: config.parser, plugins });
}

const MAX_IMAGE_BYTES = 5 * 1024 * 1024;
const IMAGE_TYPES = ["image/png", "image/jpeg", "image/gif", "image/webp"];

// Sends the file to the server and returns the image's public URL
async function uploadImage(file) {
  if (!IMAGE_TYPES.includes(file.type)) {
    throw new Error("Only PNG, JPEG, GIF or WebP images are allowed");
  }
  if (file.size > MAX_IMAGE_BYTES) {
    throw new Error("Image must be 5 MB or smaller");
  }

  const body = new FormData();
  body.append("image", file);

  // No Content-Type header here: the browser sets it for file uploads
  const res = await fetch("/uploads", {
    method: "POST",
    body,
    credentials: "include",
  });

  if (!res.ok) {
    if (res.status === 401) handleUnauthorized();
    let message = "Upload failed";
    try {
      const data = await res.json();
      if (data.error) message = data.error;
    } catch {
      // no JSON body
    }
    throw new Error(message);
  }

  const { url } = await res.json();
  return url;
}

function imageFilesFrom(list) {
  return Array.from(list ?? []).filter((f) => f.type.startsWith("image/"));
}

// Fixes characters that copying from web pages, PDFs, and photos often breaks
function cleanPastedText(text) {
  return text
    .replace(/[\u201C\u201D\u201E\u201F]/g, '"')
    .replace(/[\u2018\u2019\u201A\u201B]/g, "'")
    .replace(/[\u00A0\u202F]/g, " ");
}

// Old notes saved as { text } get converted; new ones are stored as TipTap JSON
function toDoc(content) {
  if (content?.type === "doc") return content;
  if (content?.text) {
    return {
      type: "doc",
      content: content.text.split("\n").map((line) =>
        line
          ? { type: "paragraph", content: [{ type: "text", text: line }] }
          : { type: "paragraph" }
      ),
    };
  }
  return { type: "doc", content: [{ type: "paragraph" }] };
}

const STATUS_LABEL = {
  saved: "Saved",
  unsaved: "Unsaved changes...",
  saving: "Saving...",
  error: "Could not save, will retry on your next edit",
};

function NoteEditor({ note, onSave }) {
  const [status, setStatus] = useState("saved");
  const [formatMsg, setFormatMsg] = useState("");
  const timer = useRef(null);
  const pending = useRef(null); // latest unsaved document, or null
  const onSaveRef = useRef(onSave);

  useEffect(() => {
    onSaveRef.current = onSave;
  });

  const flush = useCallback(async () => {
    clearTimeout(timer.current);
    const doc = pending.current;
    if (!doc) return;
    pending.current = null;
    setStatus("saving");
    try {
      await onSaveRef.current(note.id, doc);
      setStatus(pending.current ? "unsaved" : "saved");
    } catch {
      pending.current = pending.current ?? doc; // keep it so the next edit retries
      setStatus("error");
    }
  }, [note.id]);

  const fileInput = useRef(null);

  function flash(message) {
    setFormatMsg(message);
    setTimeout(() => setFormatMsg(""), 3000);
  }

  // Upload, then insert the image at `pos` (or at the cursor if pos is null)
  async function addImage(view, file, pos) {
    setFormatMsg("Uploading image...");
    try {
      const url = await uploadImage(file);
      const node = view.state.schema.nodes.image.create({ src: url });
      const tr =
        pos === null
          ? view.state.tr.replaceSelectionWith(node)
          : view.state.tr.insert(pos, node);
      view.dispatch(tr);
      flash("Image added");
    } catch (err) {
      flash(err.message);
    }
  }
  const [syntaxErrors, setSyntaxErrors] = useState([]);
  const syntaxTimer = useRef(null);

  // Checks the code block the cursor is in, after the user pauses typing
  function runSyntaxCheck(editorInstance) {
    clearTimeout(syntaxTimer.current);
    syntaxTimer.current = setTimeout(async () => {
      if (editorInstance.isDestroyed) return;
      const doc = editorInstance.state.doc;

      const blocks = [];
      doc.descendants((node, pos) => {
        if (node.type.name === "codeBlock") {
          blocks.push({ pos, language: node.attrs.language, code: node.textContent });
          return false;
        }
      });

      const results = await Promise.all(
        blocks.map(async (b) => ({
          ...b,
          errors: b.language
            ? (await checkSyntax(b.code, b.language).catch(() => null)) ?? []
            : [],
        }))
      );

      // If the note changed while checking, a newer check is already queued
      if (editorInstance.isDestroyed || editorInstance.state.doc !== doc) return;
      setSyntaxErrors(applySyntaxMarks(editorInstance, results));
    }, 600);
  }
  const editor = useEditor({
    extensions: [
      StarterKit.configure({ codeBlock: false }),
      CodeBlockLowlight.configure({ lowlight, enableTabIndentation: true }),
      ImageExtension.configure({ allowBase64: false }),
      SyntaxMarks,
    ],
    onCreate: ({ editor }) => runSyntaxCheck(editor),
    content: toDoc(note.content),
    shouldRerenderOnTransaction: true,
    onUpdate: ({ editor }) => {
      pending.current = editor.getJSON();
      setStatus("unsaved");
      clearTimeout(timer.current);
      timer.current = setTimeout(flush, 800);
      runSyntaxCheck(editor);
    },
    editorProps: {
      handlePaste: (view, event) => {
        const files = imageFilesFrom(event.clipboardData?.files);
        if (!files.length) {
          // no image: handle as text below
        } else {
          event.preventDefault();
          files.forEach((file) => addImage(view, file, null));
          return true;
        }

        const inCodeBlock =
            view.state.selection.$from.parent.type.name === "codeBlock";
        const text = event.clipboardData?.getData("text/plain");

        if (inCodeBlock && text) {
          event.preventDefault();
          view.dispatch(view.state.tr.insertText(cleanPastedText(text)));
          return true;
        }

        return false;
      },
      handleDrop: (view, event, _slice, moved) => {
        if (moved) return false;
        const files = imageFilesFrom(event.dataTransfer?.files);
        if (!files.length) return false;
        event.preventDefault();
        const where = view.posAtCoords({ left: event.clientX, top: event.clientY });
        const pos = where
          ? Math.min(where.pos, view.state.doc.content.size)
          : null;
        files.forEach((file) => addImage(view, file, pos));
        return true;
      },
    },
  });

  // Save anything still pending when you switch notes or leave the page
  useEffect(() => () => flush(), [flush]);
  useEffect(() => {
    const warn = (e) => {
      if (pending.current) e.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  if (!editor) return null;
  function onPickImage(e) {
    const file = e.target.files?.[0];
    e.target.value = ""; // lets you pick the same file twice in a row
    if (file) addImage(editor.view, file, null);
  }
  async function formatCurrentBlock() {
  const { $from } = editor.state.selection;
  const node = $from.parent;
  if (node.type.name !== "codeBlock") return;

  const language = node.attrs.language;
  if (!language) {
    setFormatMsg("Pick a language first");
  } else {
    const from = $from.start();
    const to = $from.end();
    try {
      const out = (await formatCode(node.textContent, language)).trimEnd();
      if (out) {
        editor
          .chain()
          .focus()
          .command(({ tr, state }) => {
            tr.replaceWith(from, to, state.schema.text(out));
            return true;
          })
          .run();
      }
      setFormatMsg("Formatted");
    } catch (err) {
      setFormatMsg(
        err.message === "unsupported"
          ? `Formatting isn't available for ${language}`
          : "Couldn't format: check the code for syntax errors"
      );
    }
  }
  setTimeout(() => setFormatMsg(""), 3000);
}

  const btn = (label, active, run) => (
    <button
      key={label}
      onClick={run}
      style={{ fontWeight: active ? "bold" : "normal", marginRight: 4 }}
    >
      {label}
    </button>
  );

  return (
    <div style={{ padding: 24 }}>
      <h2 style={{ margin: 0 }}>{note.name}</h2>
      <small>
        Created {parseDate(note.createdAt).toLocaleDateString()} ·{" "}
        {STATUS_LABEL[status]}
        {formatMsg && ` · ${formatMsg}`}
      </small>

      <div style={{ margin: "16px 0 8px" }}>
        {btn("B", editor.isActive("bold"), () =>
          editor.chain().focus().toggleBold().run()
        )}
        {btn("I", editor.isActive("italic"), () =>
          editor.chain().focus().toggleItalic().run()
        )}
        {btn("H2", editor.isActive("heading", { level: 2 }), () =>
          editor.chain().focus().toggleHeading({ level: 2 }).run()
        )}
        {btn("List", editor.isActive("bulletList"), () =>
          editor.chain().focus().toggleBulletList().run()
        )}
        <button
          onClick={() => fileInput.current?.click()}
          style={{ marginRight: 4 }}
        >
          Image
        </button>
        <input
          ref={fileInput}
          type="file"
          accept="image/png,image/jpeg,image/gif,image/webp"
          hidden
          onChange={onPickImage}
        />
        {btn("Code block", editor.isActive("codeBlock"), () =>
          editor.chain().focus().toggleCodeBlock().run()
        )}
        {editor.isActive("codeBlock") && (
          <>
          <select
            value={editor.getAttributes("codeBlock").language ?? ""}
            onChange={(e) =>
              editor
                .chain()
                .focus()
                .updateAttributes("codeBlock", { language: e.target.value || null })
                .run()
            }
          >
            {LANGUAGES.map(([value, label]) => (
              <option key={value} value={value}>
                {label}
              </option>
            ))}
          </select>
          <button onClick={formatCurrentBlock} style={{ marginLeft: 4 }}>
            Format
          </button>
          </>
        )}
        <button
          onClick={async () => {
            setFormatMsg("Preparing download...");
            try {
              const failed = await downloadMarkdown(note, editor.getJSON());
              setFormatMsg(
                failed ? `Downloaded, but ${failed} image(s) are still online links` : "Downloaded"
              );
            } catch (err) {
              console.error(err);
              setFormatMsg("Download failed");
            }
            setTimeout(() => setFormatMsg(""), 4000);
          }}
          style={{ marginLeft: 4 }}
        >
          Download
        </button>
      </div>

      <EditorContent editor={editor} />
      {syntaxErrors.length > 0 && (
        <div style={{ marginTop: 12, color: "crimson" }}>
          <strong>{syntaxErrors.length} syntax issue(s):</strong>
          <ul>
            {syntaxErrors.map((e, i) => (
              <li key={i}>
                Block {e.block}, line {e.line}: {e.message}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  );
}

function Notes({ user, onLogout }) {
  const [query, setQuery] = useState("");
  const [nodes, setNodes] = useState([]);
  const [selectedId, setSelectedId] = useState(null);

  const load = useCallback(async () => {
    setNodes(await api("/nodes"));
  }, []);

  useEffect(() => {
    load();
  }, [load]);

  const tree = useMemo(() => buildTree(nodes), [nodes]);
  const visibleTree = useMemo(() => filterTree(tree, query), [tree, query]);
  const selected = nodes.find((n) => n.id === selectedId) || null;
  const openNote = selected?.type === "note" ? selected : null;

  async function create(type) {
    const name = window.prompt(type === "folder" ? "Folder name" : "Note name");
    if (!name || !name.trim()) return;

    const parentId = selected
      ? selected.type === "folder"
        ? selected.id
        : selected.parentId
      : null;

    await api("/nodes", {
      method: "POST",
      body: JSON.stringify({ type, name: name.trim(), parentId }),
    });
    await load();
  }

  async function renameNode(id, name) {
    await api(`/nodes/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ name }),
    });
    await load();
  }

  async function deleteNode(id) {
    const node = nodes.find((n) => n.id === id);
    if (!node) return;
    const what =
      node.type === "folder"
        ? `the folder "${node.name}" and everything inside it`
        : `"${node.name}"`;
    if (!window.confirm(`Delete ${what}?`)) return;

    await api(`/nodes/${id}`, { method: "DELETE" });
    if (id === selectedId) setSelectedId(null);
    await load();
  }

  /*
  async function saveContent(id, text) {
    await api(`/nodes/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: { text } }),
    });
    await load();
  } */
  
  async function saveContent(id, doc) {
    const updated = await api(`/nodes/${id}`, {
      method: "PATCH",
      body: JSON.stringify({ content: doc }),
    });
    setNodes((prev) => prev.map((n) => (n.id === id ? { ...n, ...updated } : n)));
  }

  return (
    <div style={{ display: "flex", height: "100vh" }}>
      <aside
        style={{ width: 260, borderRight: "1px solid #888", overflow: "auto" }}
      >
        <div style={{ display: "flex", gap: 8, padding: 8 }}>
          <button onClick={() => create("folder")}>New folder</button>
          <button onClick={() => create("note")}>New file</button>
        </div>
        
        <div
          style={{
            padding: "0 8px 8px",
            fontSize: 12,
            display: "flex",
            justifyContent: "space-between",
            alignItems: "center",
            gap: 8,
          }}
        >
          <span
            title={user.email}
            style={{ overflow: "hidden", textOverflow: "ellipsis", whiteSpace: "nowrap" }}
          >
            {user.email}
          </span>
          <button onClick={onLogout}>Log out</button>
        </div>
        
        <div style={{ padding: "0 8px 8px" }}>
          <input
            type="search"
            value={query}
            onChange={(e) => setQuery(e.target.value)}
            onKeyDown={(e) => e.key === "Escape" && setQuery("")}
            placeholder="Search notes..."
            style={{ width: "100%", boxSizing: "border-box" }}
          />
        </div>
        
        {visibleTree.map((node) => (
        <TreeItem
          key={node.id}
          node={node}
          depth={0}
          selectedId={selectedId}
          onSelect={setSelectedId}
          onRename={renameNode}
          onDelete={deleteNode}
          forceOpen={query.trim() !== ""}
        />
      ))}
      {query.trim() && visibleTree.length === 0 && (
        <p style={{ padding: "8px 12px", fontSize: 13 }}>No matches</p>
      )}
      </aside>

      <main style={{ flex: 1, overflow: "auto" }}>
        {openNote ? (
          <NoteEditor key={openNote.id} note={openNote} onSave={saveContent} />
        ) : (
          <p style={{ padding: 24 }}>Select a note to start writing.</p>
        )}
      </main>
      
    </div>
    
  );
}
function GoogleButton({ onCredential }) {
  const box = useRef(null);
  const handler = useRef(onCredential);
  useEffect(() => {
    handler.current = onCredential;
  });

  useEffect(() => {
    const render = () => {
      if (!box.current) return;
      window.google.accounts.id.initialize({
        client_id: import.meta.env.VITE_GOOGLE_CLIENT_ID,
        callback: (response) => handler.current(response.credential),
      });
      window.google.accounts.id.renderButton(box.current, {
        theme: "outline",
        size: "large",
        width: 320,
      });
    };
    if (window.google?.accounts) return render();

    let script = document.getElementById("google-gsi");
    if (!script) {
      script = document.createElement("script");
      script.id = "google-gsi";
      script.src = "https://accounts.google.com/gsi/client";
      document.head.appendChild(script);
    }
    script.addEventListener("load", render);
    return () => script.removeEventListener("load", render);
  }, []);

  return <div ref={box} style={{ marginTop: 16 }} />;
}
function AuthScreen({ onAuthed }) {
  const [step, setStep] = useState("login"); // login, email, code, password
  const [email, setEmail] = useState("");
  const [code, setCode] = useState("");
  const [password, setPassword] = useState("");
  const [signupToken, setSignupToken] = useState("");
  const [wait, setWait] = useState(0); // seconds until resend unlocks
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    if (wait <= 0) return;
    const timer = setTimeout(() => setWait(wait - 1), 1000);
    return () => clearTimeout(timer);
  }, [wait]);

  const post = (path, body) =>
    api(`/auth/${path}`, { method: "POST", body: JSON.stringify(body) });

  async function run(task) {
    setError("");
    setBusy(true);
    try {
      await task();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function sendCode() {
    await post("signup/start", { email });
    setCode("");
    setWait(60);
    setStep("code");
  }

  async function sendReset() {
    await post("reset/start", { email });
    setCode("");
    setPassword("");
    setWait(60);
    setStep("reset");
  }

  const submit = {
    login: async () => onAuthed(await post("login", { email, password })),
    email: sendCode,
    forgot: sendReset,
    reset: async () => onAuthed(await post("reset/complete", { email, code, password })),
    code: async () => {
      const data = await post("signup/verify", { email, code });
      setSignupToken(data.signupToken);
      setPassword("");
      setStep("password");
    },
    password: async () =>
      onAuthed(await post("signup/complete", { signupToken, password })),
  }[step];

  function go(next) {
    setStep(next);
    setPassword("");
    setError("");
  }

  const title = {
    login: "Log in",
    email: "Create account",
    code: "Enter the code",
    password: "Choose a password",
    forgot: "Forgot password",
    reset: "Set a new password",
  }[step];

  const action = { login: "Log in", email: "Send code", code: "Verify", password: "Create account",forgot: "Send code",reset: "Reset password" }[step];

  return (
    <div style={{ maxWidth: 320, margin: "15vh auto", padding: 16 }}>
      <h2>{title}</h2>
      {step === "code" && <p>We sent a 6-digit code to {email}.</p>}
      {step === "reset" && <p>If {email} has an account, we sent it a code.</p>}

      <form
        key={step}
        onSubmit={(e) => {
          e.preventDefault();
          run(submit);
        }}
        style={{ display: "grid", gap: 8 }}
      >
        {(step === "login" || step === "email" || step === "forgot") && (
          <input
            type="email"
            placeholder="Email"
            autoComplete="email"
            value={email}
            onChange={(e) => setEmail(e.target.value)}
            required
          />
        )}
        {(step === "code" || step === "reset") && (
          <input
            inputMode="numeric"
            autoComplete="one-time-code"
            placeholder="6-digit code"
            maxLength={6}
            value={code}
            onChange={(e) => setCode(e.target.value.replace(/\D/g, ""))}
            autoFocus
            required
          />
        )}
        {step === "login" && <button onClick={() => go("forgot")}>Forgot password?</button>}
        {(step === "login" || step === "password"|| step === "reset") && (
          <input
            type="password"
            placeholder="Password (8+ characters)"
            autoComplete={step === "login" ? "current-password" : "new-password"}
            minLength={step === "login" ? 8 : undefined}
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
          />
        )}
        <button type="submit" disabled={busy}>
          {busy ? "Please wait..." : action}
        </button>
      </form>

      {error && <p style={{ color: "crimson" }}>{error}</p>}

      {(step === "login" || step === "email") && (
        <GoogleButton
          onCredential={(credential) =>
            run(async () => onAuthed(await post("google", { credential })))
          }
        />
      )}

      {step === "code" && (
        <p>
          <button disabled={busy || wait > 0} onClick={() => run(sendCode)}>
            {wait > 0 ? `Resend in ${wait}s` : "Resend code"}
          </button>{" "}
          <button onClick={() => go("email")}>Change email</button>
        </p>
      )}
      

      <p>
        {step === "login" ? (
          <button onClick={() => go("email")}>Create an account</button>
        ) : (
          <button onClick={() => go("login")}>Back to log in</button>
        )}
      </p>
    </div>
  );
}

export default function App() {
  const [user, setUser] = useState(null);
  const [checking, setChecking] = useState(true);

  useEffect(() => {
    setUnauthorizedHandler(() => setUser(null));
    // The cookie is invisible to JavaScript, so we ask the server who we are
    api("/auth/me")
      .then(setUser)
      .catch(() => setUser(null))
      .finally(() => setChecking(false));
  }, []);

  async function logout() {
    await api("/auth/logout", { method: "POST" });
    setUser(null);
  }

  if (checking) return <p style={{ padding: 24 }}>Loading...</p>;
  if (!user) return <AuthScreen onAuthed={setUser} />;
  return <Notes user={user} onLogout={logout} />;
}