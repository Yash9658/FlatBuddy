import { Router } from "express";
import {
  createProperty,
  deleteProperty,
  getLandlordAnalytics,
  getPropertyById,
  listMyProperties,
  listProperties,
  updateProperty,
} from "../controllers/property.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";

const router = Router();

router.get("/", asyncHandler(listProperties));
router.get("/analytics", requireAuth, asyncHandler(getLandlordAnalytics));
router.get("/mine", requireAuth, asyncHandler(listMyProperties));
router.get("/:id", asyncHandler(getPropertyById));
router.post("/", requireAuth, asyncHandler(createProperty));
router.patch("/:id", requireAuth, asyncHandler(updateProperty));
router.delete("/:id", requireAuth, asyncHandler(deleteProperty));

export default router;
