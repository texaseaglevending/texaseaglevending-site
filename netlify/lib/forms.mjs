// Store for website form submissions shown on the admin dashboard.
import { getStore } from "@netlify/blobs";
export const formsStore = (context) => getStore({ name: "forms-" + ((context && context.deploy && context.deploy.context) || "dev"), consistency: "strong" });

// Brad's label for each message, saved under "status/<message id>". The message itself is never changed or deleted.
export const STATUSES = ["new", "followup", "won", "notviable", "done"];
