#!/usr/bin/env node
// First-Time Admin Setup Wizard
// ----------------------------
// Run once after installing the backend to create the first admin account
// and seed the trending homepage terms.
//
// Usage:
//   npm run setup          # interactive prompts (TTY)
//   node setup-wizard.js   # same thing
//
// Admin accounts are created through this wizard / the seed script, or via
// the one-time public web endpoint (POST /api/setup/admin), which closes as
// soon as an admin account exists. The admin account
// uses the same anchor id the seed script uses, so a re-run is idempotent:
// it keeps the existing admin, restores the isMainAdmin flag if it was
// lost, and continues with the remaining steps.

import readline from "node:readline/promises";
import dotenv from "dotenv";
import mongoose from "mongoose";
import User from "./models/User.js";
import Trending from "./models/Trending.js";

dotenv.config();

const ADMIN_ANCHOR_ID = "69f48421dbf4d5ee2e09e613";
const DEFAULT_ADMIN_NAME = "Admin User";
const DEFAULT_ADMIN_EMAIL = "admin@example.com";
const MIN_PASSWORD_LENGTH = 8;

const trendingTerms = [
  { name: "iPhone", icon: "📱", order: 1, status: "active" },
  { name: "AirPods", icon: "🎧", order: 2, status: "active" },
  { name: "Smart Watch", icon: "⌚", order: 3, status: "active" },
  { name: "Laptop", icon: "💻", order: 4, status: "active" },
  { name: "Headphones", icon: "🎧", order: 5, status: "active" },
  { name: "Speaker", icon: "🔊", order: 6, status: "active" },
];

const isTTY = process.stdin.isTTY === true;

const green = (s) => `\x1b[32m${s}\x1b[0m`;
const yellow = (s) => `\x1b[33m${s}\x1b[0m`;
const red = (s) => `\x1b[31m${s}\x1b[0m`;
const cyan = (s) => `\x1b[36m${s}\x1b[0m`;

function printStep(n, total, title) {
  console.log(`\n${cyan(`Step ${n}/${total}`)} — ${title}`);
  console.log("-".repeat(56));
}

function fail(message) {
  console.error(`\n${red("Error:")} ${message}`);
  process.exit(1);
}

// --- prompt helpers ---------------------------------------------------

let rl = null;

function getRl() {
  if (!rl) {
    rl = readline.createInterface({ input: process.stdin, output: process.stdout });
  }
  return rl;
}

async function readText(prompt, { defaultValue } = {}) {
  const line = await getRl().question(`${prompt}${defaultValue ? ` (${defaultValue})` : ""}: `);
  const value = line.trim();
  return value || defaultValue || "";
}

function readSecret(prompt) {
  return new Promise((resolve) => {
    process.stdin.setRawMode(true);
    process.stdin.resume();
    let buf = "";
    const onData = (chunk) => {
      for (const ch of chunk.toString()) {
        if (ch === "\r" || ch === "\n") {
          process.stdin.removeListener("data", onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          process.stdout.write("\n");
          resolve(buf);
          return;
        }
        if (ch === "\u0003") {
          process.stdin.removeListener("data", onData);
          process.stdin.setRawMode(false);
          process.stdin.pause();
          console.log();
          process.exit(1);
        }
        if (ch === "\u007f" || ch === "\b") {
          buf = buf.slice(0, -1);
          continue;
        }
        buf += ch;
      }
    };
    process.stdin.on("data", onData);
    process.stdout.write(prompt);
  });
}

function isValidEmail(email) {
  return /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);
}

async function main() {
  console.log("============================================");
  console.log("  First-Time Admin Setup Wizard");
  console.log("============================================");

  await checkConfigAndConnect();
  await createOrReportAdmin();
  await seedTrendingTerms();
  await printSummary();
}

async function checkConfigAndConnect() {
  const missing = [];
  if (!process.env.MONGO_URI) missing.push("MONGO_URI");
  if (!process.env.JWT_SECRET) missing.push("JWT_SECRET");

  if (missing.length) {
    fail(`Missing required .env keys: ${missing.join(", ")}. Add them to backend/.env (see backend/.env.example) and re-run.`);
  }

  printStep(1, 4, "Config check & database connection");
  console.log("  MONGO_URI   present");
  console.log(`  JWT_SECRET  ${process.env.JWT_SECRET ? "present" : "MISSING"}`);

  try {
    const conn = await mongoose.connect(process.env.MONGO_URI, {
      compressors: ["zlib"],
      zlibCompressionLevel: 3,
      serverSelectionTimeoutMS: 15000,
    });
    console.log(green(`  Connected to MongoDB (${conn.connection.host})`));
  } catch (err) {
    fail(`Could not connect to MongoDB: ${err.message}\n  Check MONGO_URI in backend/.env and your network/Atlas access.`);
  }
}

async function createOrReportAdmin() {
  printStep(2, 4, "Create / confirm first admin account");

  const existingAdmins = await User.find({ role: "admin" });
  if (existingAdmins.length > 0) {
    const existing = existingAdmins[0];
    console.log(yellow(`  Admin already exists: ${existing.email}`));
    if (!existing.isMainAdmin) {
      existing.isMainAdmin = true;
      await existing.save();
      console.log(green("  Restored isMainAdmin flag on the existing admin"));
    } else {
      console.log("  isMainAdmin flag already set");
    }
    return;
  }

  let name, email, password;

  if (isTTY) {
    name = await readText("Admin name", { defaultValue: DEFAULT_ADMIN_NAME });
    email = await readText("Admin email", { defaultValue: DEFAULT_ADMIN_EMAIL });
    if (!isValidEmail(email)) {
      fail(`Invalid email address: "${email}"`);
    }
    password = await readSecret("Password (min 8 chars, hidden): ");
    if (password.length < MIN_PASSWORD_LENGTH) {
      fail(`Password must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
    const confirm = await readSecret("Confirm password: ");
    if (confirm !== password) {
      fail("Passwords do not match.");
    }
  } else {
    name = DEFAULT_ADMIN_NAME;
    email = process.env.ADMIN_EMAIL || DEFAULT_ADMIN_EMAIL;
    password = process.env.ADMIN_PASSWORD;
    if (!password) {
      fail("Non-interactive mode: ADMIN_PASSWORD must be set in backend/.env (or run interactively).");
    }
    if (!isValidEmail(email)) {
      fail(`Invalid admin email: "${email}"`);
    }
    if (password.length < MIN_PASSWORD_LENGTH) {
      fail(`ADMIN_PASSWORD must be at least ${MIN_PASSWORD_LENGTH} characters.`);
    }
  }

  const existingByEmail = await User.findOne({ email });
  if (existingByEmail && String(existingByEmail._id) !== ADMIN_ANCHOR_ID) {
    fail(`A user with email "${email}" already exists. Choose a different email.`);
  }

  await User.create({
    _id: new mongoose.Types.ObjectId(ADMIN_ANCHOR_ID),
    name,
    email,
    password,
    role: "admin",
    isMainAdmin: true,
  });
  console.log(green(`  Created admin account: ${email}`));
}

async function seedTrendingTerms() {
  printStep(3, 4, "Seed trending homepage terms");

  for (const term of trendingTerms) {
    await Trending.findOneAndUpdate({ name: term.name }, term, {
      upsert: true,
      returnDocument: 'after',
    });
    console.log(`  ${term.icon} ${term.name} (order ${term.order})`);
  }
  console.log(green("  Trending terms seeded"));
}

async function printSummary() {
  printStep(4, 4, "Summary & verification");

  const admin = (await User.findOne({ role: "admin" })) || null;
  const trendingCount = await Trending.countDocuments();

  console.log(`  Admin:            ${admin ? admin.email : "NOT FOUND"}`);
  console.log(`  Role:             ${admin ? admin.role : "n/a"}`);
  console.log(`  Main Admin:       ${admin && admin.isMainAdmin ? "yes" : "no"}`);
  console.log(`  Trending terms:   ${trendingCount}`);
  console.log(`  Database:         ${green("connected")}`);

  if (admin && admin.role === "admin" && admin.isMainAdmin) {
    console.log(`\n${green("Setup complete.")} Log in as ${admin.email} and open /admin/dashboard.`);
  } else {
    console.log(`\n${yellow("Warning: admin account not fully verified. Review the output above.")}`);
  }

  await mongoose.disconnect();
  process.exit(0);
}

main().catch((err) => {
  console.error(`\n${red("Fatal error:")} ${err.message}`);
  process.exit(1);
});

