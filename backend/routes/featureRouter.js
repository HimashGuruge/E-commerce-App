import express from "express";
import {
  createFeature,
  getFeatures,
  updateFeature,
  deleteFeature,
} from "../controller/featureController.js";
import authMiddleware, { adminOnly } from "../middleware/authMiddleware.js";

const router = express.Router();

// Public: anyone can view features. Admin-only: create/update/delete.
router.get("/", getFeatures);
router.post("/", authMiddleware, adminOnly, createFeature);
router.put("/:id", authMiddleware, adminOnly, updateFeature);
router.delete("/:id", authMiddleware, adminOnly, deleteFeature);

export default router;
