import { Router } from "express";
import {
  cancelVisitRequest,
  createVisitRequest,
  listVisits,
  updateVisitRequest,
} from "../controllers/visit.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { asyncHandler } from "../utils/async-handler.js";

const router = Router();

router.get("/", requireAuth, asyncHandler(listVisits));
router.post("/", requireAuth, asyncHandler(createVisitRequest));
router.patch("/:id", requireAuth, asyncHandler(updateVisitRequest));
router.delete("/:id", requireAuth, asyncHandler(cancelVisitRequest));

export default router;
