// Usage: npm run key:new -- <customer-name>
import { createHash, randomBytes } from "node:crypto";

const name = process.argv[2];
if (!/^[a-z0-9-]{1,40}$/.test(name ?? "")) {
  console.error("Usage: npm run key:new -- <name>   (lowercase letters, digits, dashes)");
  process.exit(1);
}
const key = `sp_${randomBytes(32).toString("base64url")}`;
console.log(`API key (give to the customer, shown once):\n  ${key}\n`);
console.log(`Add to API_KEYS on the server, comma-separated:\n  ${name}:${createHash("sha256").update(key).digest("hex")}`);
