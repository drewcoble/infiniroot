import { defineApp } from "convex/server";
import resend from "@convex-dev/resend/convex.config";

// Resend's Convex component (story 177) queues every email, batches them
// under Resend's rate limit, retries failed calls and dedupes by
// idempotency key. It reads RESEND_API_KEY itself. See EMAIL.md.
const app = defineApp();
app.use(resend);

export default app;
