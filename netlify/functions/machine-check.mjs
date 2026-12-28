// Hourly: has any machine gone quiet for too long? See netlify/lib/watch.mjs for the rules.
import { runCheck } from "../lib/alerts.mjs";
export default async (req, context) => { console.log("machine check", JSON.stringify(await runCheck(context))); };
export const config = { schedule: "7 * * * *" };
