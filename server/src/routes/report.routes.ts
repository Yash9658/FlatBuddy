import { Router } from "express";
import { createReport, listMyReports } from "../controllers/report.controller.js";
import { requireAuth } from "../middleware/auth.js";
import { createRateLimit } from "../middleware/rate-limit.js";
import { asyncHandler } from "../utils/async-handler.js";

const router = Router();
const reportWriteLimiter = createRateLimit({
  windowMs: 15 * 60 * 1000,
  maxRequests: 15,
  keyPrefix: "report-write",
});

router.get("/mine", requireAuth, asyncHandler(listMyReports));
router.post("/", requireAuth, reportWriteLimiter, asyncHandler(createReport));

export default router;
