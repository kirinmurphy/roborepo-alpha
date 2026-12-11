// The scratch folder name a plan's case study draft lives in. Scratch folders are shared by every
// repo on the account and plan ids are unique only within a repo, so the name carries a hash of both:
// one repo's unsaved draft is never found, and saved as its own, by another repo's close. The plan id
// is kept, shortened, so a person can still tell the folder apart, and the whole name stays inside
// the scratch name rule's 100 characters for an id of any length.
import { createHash } from "node:crypto";

const READABLE_ID_LENGTH = 40;

export function caseStudyScratchName({ repositoryId, planId }) {
  const readable = planId.replace(/[^A-Za-z0-9._-]/g, "-").slice(0, READABLE_ID_LENGTH);
  const key = createHash("sha256").update(`${repositoryId}\0${planId}`).digest("hex").slice(0, 12);
  return `case-study-${readable}-${key}`;
}
