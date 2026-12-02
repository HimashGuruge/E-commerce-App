import express from "express";
import jwt from "jsonwebtoken";
import asyncHandler from "express-async-handler";
import User from "../models/User.js";
import { appConfig } from "../config/env.js";

const router = express.Router();

const MIN_PASSWORD_LENGTH = 8;

const isValidEmail = (email) => /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email);

// Public: tells the storefront whether the first-time admin setup is still needed.
// setupRequired is true only while no admin account exists at all.
router.get("/status", asyncHandler(async (req, res) => {
  const adminCount = await User.countDocuments({ role: "admin" });
  res.json({ success: true, setupRequired: adminCount === 0 });
}));

// Public: create the first admin account. Only allowed while no admin exists.
// Once an admin account exists this endpoint is closed, so nobody can create
// extra admin accounts through the public UI.
router.post("/admin", asyncHandler(async (req, res) => {
  const { name, email, password, confirmPassword } = req.body || {};

  if (!name || !name.trim()) {
    res.status(400);
    throw new Error("Admin name is required");
  }

  const normalizedEmail = (email || "").trim().toLowerCase();
  if (!normalizedEmail || !isValidEmail(normalizedEmail)) {
    res.status(400);
    throw new Error("Please enter a valid email address");
  }

  if (!password || password.length < MIN_PASSWORD_LENGTH) {
    res.status(400);
    throw new Error(`Password must be at least ${MIN_PASSWORD_LENGTH} characters`);
  }

  if (confirmPassword !== undefined && confirmPassword !== password) {
    res.status(400);
    throw new Error("Passwords do not match");
  }

  const adminCount = await User.countDocuments({ role: "admin" });
  if (adminCount > 0) {
    res.status(403);
    throw new Error("An admin account already exists. Admin setup is closed.");
  }

  const existingByEmail = await User.findOne({ email: normalizedEmail });
  if (existingByEmail) {
    res.status(400);
    throw new Error("A user with this email already exists");
  }

  const user = await User.create({
    name: name.trim(),
    email: normalizedEmail,
    password,
    role: "admin",
    isMainAdmin: true,
  });

  const token = jwt.sign({ id: user._id, role: user.role }, appConfig.jwtSecret, { expiresIn: "30d" });

  res.json({
    success: true,
    token,
    role: user.role,
    message: "Admin account created",
  });
}));

export default router;
