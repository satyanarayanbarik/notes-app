import express from "express";
import uploadsRouter from "./uploads.js";
import cors from "cors";
import cookieParser from "cookie-parser";
import "dotenv/config";
import { db } from "./src/prisma/db.ts";
import authRouter, { requireAuth } from "./auth.js";
import { rateLimit } from "express-rate-limit";

const app = express();
app.use(cors({ origin: "http://localhost:5173", credentials: true }));
app.use(express.json({ limit: "2mb" }));
app.use(cookieParser());

const nodes = db.orm.public.Node;

app.get("/health", (req, res) => {
  res.json({ status: "ok" });
});

const limiter = (limit, minutes, extra = {}) =>
  rateLimit({
    windowMs: minutes * 60_000,
    limit,
    standardHeaders: true,
    legacyHeaders: false,
    message: { error: "Too many attempts. Try again later" },
    ...extra,
  });

// Guessing passwords or codes: only failed tries count
app.use(
  ["/auth/login", "/auth/signup/verify", "/auth/signup/complete", "/auth/reset/complete", "/auth/google"],
  limiter(10, 15, { skipSuccessfulRequests: true })
);
// Sending emails
app.use(["/auth/signup/start", "/auth/reset/start"], limiter(5, 60));
// Image uploads
app.use("/uploads", limiter(30, 60));

app.use("/auth", authRouter);

app.use("/uploads", uploadsRouter);

// Everything under /nodes now requires a valid login cookie
app.use("/nodes", requireAuth);

// Is candidateId the same node as nodeId, or somewhere inside it?
async function isSelfOrDescendant(nodeId, candidateId) {
  let currentId = candidateId;
  while (currentId) {
    if (currentId === nodeId) return true;
    const current = await nodes.where({ id: currentId }).first();
    currentId = current ? current.parentId : null;
  }
  return false;
}

// List all of this user's folders and notes
app.get("/nodes", async (req, res) => {
  try {
    const rows = await nodes.where({ userId: req.userId }).all();
    res.json(rows);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load nodes" });
  }
});

// Create a folder or a note
app.post("/nodes", async (req, res) => {
  const { parentId = null, type, name } = req.body;

  if (!["folder", "note"].includes(type) || !name) {
    return res
      .status(400)
      .json({ error: "type must be 'folder' or 'note', and name is required" });
  }

  try {
    // The parent must be one of this user's own folders
    if (parentId) {
      const parent = await nodes.where({ id: parentId, userId: req.userId }).first();
      if (!parent || parent.type !== "folder") {
        return res.status(400).json({ error: "Parent must be one of your folders" });
      }
    }

    const created = await nodes.create({
      userId: req.userId,
      parentId,
      type,
      name,
    });
    res.status(201).json(created);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create node" });
  }
});

// Rename, edit content, reorder, or move a node
app.patch("/nodes/:id", async (req, res) => {
  const { id } = req.params;

  try {
    const existing = await nodes.where({ id, userId: req.userId }).first();
    if (!existing) return res.status(404).json({ error: "Node not found" });

    const data = {};
    for (const field of ["name", "content", "position", "parentId"]) {
      if (req.body[field] !== undefined) data[field] = req.body[field];
    }
    if (Object.keys(data).length === 0) {
      return res.status(400).json({ error: "Nothing to update" });
    }

    if (data.parentId) {
      const newParent = await nodes.where({ id: data.parentId, userId: req.userId }).first();
      if (!newParent || newParent.type !== "folder") {
        return res.status(400).json({ error: "New parent must be one of your folders" });
      }
      if (await isSelfOrDescendant(id, data.parentId)) {
        return res.status(400).json({ error: "Cannot move a folder into itself or its own subfolder" });
      }
    }

    const updated = await nodes.where({ id }).update(data);
    res.json(updated);
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not update node" });
  }
});

// Delete a node (a folder takes everything inside it along)
app.delete("/nodes/:id", async (req, res) => {
  const { id } = req.params;

  try {
    const existing = await nodes.where({ id, userId: req.userId }).first();
    if (!existing) return res.status(404).json({ error: "Node not found" });

    await nodes.where({ id }).delete();
    res.status(204).end();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not delete node" });
  }
});

const PORT = process.env.PORT || 4000;
app.listen(PORT, () => console.log(`Server is running on port ${PORT}`));