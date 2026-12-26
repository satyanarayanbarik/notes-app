import { sendMail } from "./mail.js";

const to = process.argv[2];
if (!to) {
  console.log("Usage: node test-mail.js you@example.com");
  process.exit(1);
}

await sendMail({ to, subject: "Notes App test", text: "Email sending works." });
console.log("Sent to", to);