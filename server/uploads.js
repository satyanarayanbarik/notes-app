import "dotenv/config";
import { Router } from "express";
import multer from "multer";
import { fileTypeFromBuffer } from "file-type";
import { randomUUID } from "node:crypto";
import { S3Client, PutObjectCommand } from "@aws-sdk/client-s3";
import { requireAuth } from "./auth.js";

const {
  R2_ACCOUNT_ID,
  R2_ACCESS_KEY_ID,
  R2_SECRET_ACCESS_KEY,
  R2_BUCKET,
  R2_PUBLIC_URL,
} = process.env;

if (!R2_ACCOUNT_ID || !R2_ACCESS_KEY_ID || !R2_SECRET_ACCESS_KEY || !R2_BUCKET || !R2_PUBLIC_URL) {
  throw new Error("R2 settings are missing from server/.env");
}

const r2 = new S3Client({
  region: "auto",
  endpoint: `https://${R2_ACCOUNT_ID}.r2.cloudflarestorage.com`,
  credentials: {
    accessKeyId: R2_ACCESS_KEY_ID,
    secretAccessKey: R2_SECRET_ACCESS_KEY,
  },
  // Avoids extra checksum headers that some R2 setups reject
  requestChecksumCalculation: "WHEN_REQUIRED",
  responseChecksumValidation: "WHEN_REQUIRED",
});

const MAX_BYTES = 5 * 1024 * 1024; // 5 MB
const ALLOWED = new Set(["image/png", "image/jpeg", "image/gif", "image/webp"]);
const PUBLIC_URL = R2_PUBLIC_URL.replace(/\/$/, "");

const upload = multer({
  storage: multer.memoryStorage(),
  limits: { fileSize: MAX_BYTES, files: 1 },
});

const router = Router();

router.post("/", requireAuth, (req, res) => {
  upload.single("image")(req, res, async (err) => {
    if (err) {
      const tooBig = err.code === "LIMIT_FILE_SIZE";
      return res
        .status(tooBig ? 413 : 400)
        .json({ error: tooBig ? "Image must be 5 MB or smaller" : "Upload failed" });
    }
    if (!req.file) return res.status(400).json({ error: "No image uploaded" });

    // Check the real file type from its bytes, not the name the client sent
    const type = await fileTypeFromBuffer(req.file.buffer);
    if (!type || !ALLOWED.has(type.mime)) {
      return res.status(400).json({ error: "Only PNG, JPEG, GIF or WebP images are allowed" });
    }

    const key = `${req.userId}/${randomUUID()}.${type.ext}`;

    try {
      await r2.send(
        new PutObjectCommand({
          Bucket: R2_BUCKET,
          Key: key,
          Body: req.file.buffer,
          ContentType: type.mime,
          CacheControl: "public, max-age=31536000, immutable",
        })
      );
      res.status(201).json({ url: `${PUBLIC_URL}/${key}`, key });
    } catch (e) {
      console.error(e);
      res.status(500).json({ error: "Could not store image" });
    }
  });
});

export default router;