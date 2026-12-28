import "dotenv/config";
import nodemailer from "nodemailer";

const { EMAIL_USER, EMAIL_APP_PASSWORD } = process.env;

if (!EMAIL_USER || !EMAIL_APP_PASSWORD) {
  throw new Error("EMAIL_USER or EMAIL_APP_PASSWORD is missing from server/.env");
}

const transporter = nodemailer.createTransport({
  service: "gmail",
  auth: { user: EMAIL_USER, pass: EMAIL_APP_PASSWORD },
});

export function sendMail({ to, subject, text }) {
  return transporter.sendMail({
    from: `"Notes App" <${EMAIL_USER}>`,
    to,
    subject,
    text,
  });
}
// Not awaited, so a mail problem never blocks or slows signup
export function sendWelcome(to) {
  sendMail({
    to,
    subject: "Welcome to Notes App",
    text: "Your account is ready. You're now signed in to Notes App.\n\nHappy note-taking!",
  }).catch((err) => console.error("Welcome email failed:", err));
}