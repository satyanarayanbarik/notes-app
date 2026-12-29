import "dotenv/config";
import { Router } from "express";
import bcrypt from "bcryptjs";
import jwt from "jsonwebtoken";
import { db } from "./src/prisma/db.ts";
import crypto from "node:crypto";
import { sendMail, sendWelcome } from "./mail.js";
import { OAuth2Client } from "google-auth-library";

if (!process.env.JWT_SECRET) {
  throw new Error("JWT_SECRET is missing from server/.env");
}

const users = db.orm.public.User;
const emailCodes = db.orm.public.EmailCode;
// A different secret, so a signup token can never work as a login cookie
const SIGNUP_SECRET = `${process.env.JWT_SECRET}:signup`;

const cleanEmail = (v) => String(v ?? "").trim().toLowerCase();
const parseTime = (v) => new Date(v.replace(" ", "T").replace(/\+00$/, "Z")).getTime();
const hashCode = (code) =>
  crypto.createHmac("sha256", process.env.JWT_SECRET).update(code).digest("hex");
const router = Router();

const COOKIE_NAME = "token";
const COOKIE_BASE = {
  httpOnly: true, // scripts in the page can't read it
  sameSite: "lax", // not sent on most cross-site requests
  secure: process.env.NODE_ENV === "production", // HTTPS only when deployed
};
const COOKIE_OPTIONS = { ...COOKIE_BASE, maxAge: 7 * 24 * 60 * 60 * 1000 }; // 7 days

// Used so a login for an unknown email takes as long as one for a real email
const DUMMY_HASH = bcrypt.hashSync("not-a-real-password", 12);

function setSession(res, user) {
  const token = jwt.sign({ sub: user.id, v: user.sessionVersion }, process.env.JWT_SECRET, {
    expiresIn: "7d",
  });
  res.cookie(COOKIE_NAME, token, COOKIE_OPTIONS);
}

const publicUser = (user) => ({ id: user.id, email: user.email });

// The door reader: runs before protected routes
export async function requireAuth(req, res, next) {
  const token = req.cookies?.[COOKIE_NAME];
  if (!token) return res.status(401).json({ error: "Not logged in" });

  let payload;
  try {
    payload = jwt.verify(token, process.env.JWT_SECRET);
  } catch {
    return res.status(401).json({ error: "Invalid or expired session" });
  }

  try {
    const user = await users.where({ id: payload.sub }).first();
    if (!user || (payload.v ?? 0) !== user.sessionVersion) {
      return res.status(401).json({ error: "Invalid or expired session" });
    }
    req.userId = user.id;
    next();
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not check your session" });
  }
}

router.post("/signup/start", async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!email.includes("@") || email.length > 254) {
    return res.status(400).json({ error: "Enter a valid email" });
  }

  try {
    const user = await users.where({ email }).first();
    if (user?.emailVerified) {
      return res.status(409).json({ error: "That email is already registered" });
    }

    const old = await emailCodes.where({ email, purpose: "verify" }).first();
    if (old && Date.now() - parseTime(old.createdAt) < 60_000) {
      return res.status(429).json({ error: "Wait a minute before asking for a new code" });
    }
    if (old) await emailCodes.where({ id: old.id }).delete();

    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    const row = await emailCodes.create({
      email,
      purpose: "verify",
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });
    try {
      await sendMail({
        to: email,
        subject: "Your Notes App code",
        text: `Your code is ${code}. It expires in 10 minutes.`,
      });
    } catch (err) {
      await emailCodes.where({ id: row.id }).delete();
      throw err;
    }
    res.json({ message: "Code sent" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not send the code" });
  }
});

router.post("/signup/verify", async (req, res) => {
  const email = cleanEmail(req.body.email);
  const code = String(req.body.code ?? "").trim();

  try {
    const row = await emailCodes.where({ email, purpose: "verify" }).first();
    if (!row || parseTime(row.expiresAt) < Date.now() || row.attempts >= 5) {
      return res.status(400).json({ error: "Code expired. Ask for a new one" });
    }
    await emailCodes.where({ id: row.id }).update({ attempts: row.attempts + 1 });

    if (hashCode(code) !== row.codeHash) {
      return res.status(400).json({ error: "Wrong code" });
    }
    await emailCodes.where({ id: row.id }).delete();

    const signupToken = jwt.sign({ email }, SIGNUP_SECRET, { expiresIn: "10m" });
    res.json({ signupToken });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not check the code" });
  }
});

router.post("/signup/complete", async (req, res) => {
  const password = String(req.body.password ?? "");
  if (password.length < 8 || password.length > 72) {
    return res.status(400).json({ error: "Password must be 8 to 72 characters" });
  }

  let email;
  try {
    ({ email } = jwt.verify(String(req.body.signupToken ?? ""), SIGNUP_SECRET));
  } catch {
    return res.status(400).json({ error: "Signup expired. Start again" });
  }

  try {
    const existing = await users.where({ email }).first();
    if (existing?.emailVerified) {
      return res.status(409).json({ error: "That email is already registered" });
    }

    const data = { passwordHash: await bcrypt.hash(password, 12), emailVerified: true };
    const user = existing
      ? await users.where({ id: existing.id }).update(data)
      : await users.create({ email, ...data });

    setSession(res, user);
    sendWelcome(email);
    res.status(201).json(publicUser(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not create the account" });
  }
});

router.post("/login", async (req, res) => {
  const email = String(req.body.email ?? "").trim().toLowerCase();
  const password = String(req.body.password ?? "");

  try {
    const user = await users.where({ email }).first();
        const ok = await bcrypt.compare(password, user?.passwordHash ?? DUMMY_HASH);

    if (!user?.passwordHash || !ok) {
      return res.status(401).json({ error: "Invalid email or password" });
    }
    if (!user.emailVerified) {
      return res.status(403).json({ error: "Verify your email first, using Create account" });
    }

    setSession(res, user);
    res.json(publicUser(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not log in" });
  }
});

router.post("/logout", (req, res) => {
  res.clearCookie(COOKIE_NAME, COOKIE_BASE);
  res.status(204).end();
});

// "Who am I?" The frontend calls this on page load
router.get("/me", requireAuth, async (req, res) => {
  try {
    const user = await users.where({ id: req.userId }).first();
    if (!user) return res.status(401).json({ error: "Account no longer exists" });
    res.json(publicUser(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not load account" });
  }
});
const googleClient = new OAuth2Client();
const googleClientId = process.env.GOOGLE_CLIENT_ID;
if (!googleClientId) throw new Error("GOOGLE_CLIENT_ID is missing from server/.env");

router.post("/google", async (req, res) => {
  let payload;
  try {
    const ticket = await googleClient.verifyIdToken({
      idToken: String(req.body.credential ?? ""),
      audience: googleClientId,
    });
    payload = ticket.getPayload();
  } catch (err) {
    console.error(err);
    return res.status(401).json({ error: "Google sign-in failed" });
  }
  if (!payload.email_verified) {
    return res.status(401).json({ error: "Google hasn't verified this email" });
  }

  const email = cleanEmail(payload.email);
  const googleId = payload.sub;

  try {
    let user = await users.where({ googleId }).first();

    if (!user) {
      const existing = await users.where({ email }).first();
      if (!existing) {
        user = await users.create({ email, googleId, emailVerified: true });
        sendWelcome(email);
      } else {
        // Google only vouches fully for Gmail and Workspace addresses
        const trusted = email.endsWith("@gmail.com") || Boolean(payload.hd);
        if (!trusted || existing.googleId) {
          return res.status(409).json({ error: "This email has an account. Log in with your password" });
        }
        const data = { googleId, emailVerified: true };
        if (!existing.emailVerified) {
          data.passwordHash = null;
          data.sessionVersion = existing.sessionVersion + 1;
          sendWelcome(email);
        }
        user = await users.where({ id: existing.id }).update(data);
      }
    }

    setSession(res, user);
    res.json(publicUser(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not sign in with Google" });
  }
});

router.post("/reset/start", async (req, res) => {
  const email = cleanEmail(req.body.email);
  if (!email.includes("@") || email.length > 254) {
    return res.status(400).json({ error: "Enter a valid email" });
  }

  try {
    const old = await emailCodes.where({ email, purpose: "reset" }).first();
    if (old && Date.now() - parseTime(old.createdAt) < 60_000) {
      return res.status(429).json({ error: "Wait a minute before asking for a new code" });
    }
    if (old) await emailCodes.where({ id: old.id }).delete();

    // A row is stored for any address, so the replies don't reveal who has an account
    const code = String(crypto.randomInt(0, 1_000_000)).padStart(6, "0");
    await emailCodes.create({
      email,
      purpose: "reset",
      codeHash: hashCode(code),
      expiresAt: new Date(Date.now() + 10 * 60_000).toISOString(),
      createdAt: new Date().toISOString(),
    });

    if (await users.where({ email }).first()) {
      sendMail({
        to: email,
        subject: "Reset your Notes App password",
        text: `Your code is ${code}. It expires in 10 minutes. If you didn't ask for this, ignore this email.`,
      }).catch((err) => console.error("Reset email failed:", err));
    }
    res.json({ message: "If that account exists, a code was sent" });
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not send the code" });
  }
});

router.post("/reset/complete", async (req, res) => {
  const email = cleanEmail(req.body.email);
  const code = String(req.body.code ?? "").trim();
  const password = String(req.body.password ?? "");
  if (password.length < 8 || password.length > 72) {
    return res.status(400).json({ error: "Password must be 8 to 72 characters" });
  }

  try {
    const row = await emailCodes.where({ email, purpose: "reset" }).first();
    if (!row || parseTime(row.expiresAt) < Date.now() || row.attempts >= 5) {
      return res.status(400).json({ error: "Code expired. Ask for a new one" });
    }
    await emailCodes.where({ id: row.id }).update({ attempts: row.attempts + 1 });
    if (hashCode(code) !== row.codeHash) {
      return res.status(400).json({ error: "Wrong code" });
    }
    await emailCodes.where({ id: row.id }).delete();

    const existing = await users.where({ email }).first();
    if (!existing) return res.status(400).json({ error: "Code expired. Ask for a new one" });

    const user = await users.where({ id: existing.id }).update({
      passwordHash: await bcrypt.hash(password, 12),
      emailVerified: true,
      sessionVersion: existing.sessionVersion + 1,
    });
    setSession(res, user);
    res.json(publicUser(user));
  } catch (err) {
    console.error(err);
    res.status(500).json({ error: "Could not reset the password" });
  }
});

export default router;