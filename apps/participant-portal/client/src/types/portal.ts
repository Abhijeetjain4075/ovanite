export const PROJECT_STATUSES = ["In progress", "Beta", "Live", "Paused", "Archived"] as const;
export type ProjectStatus = (typeof PROJECT_STATUSES)[number];

export const SUBMISSION_CATEGORIES = [
  "Developer tools",
  "Education",
  "Climate & energy",
  "Health & care",
  "Finance & commerce",
  "Public interest",
  "Creative tools",
  "Other",
] as const;
export type SubmissionCategory = (typeof SUBMISSION_CATEGORIES)[number];

export function isProjectStatus(value: string): value is ProjectStatus {
  return (PROJECT_STATUSES as readonly string[]).includes(value);
}

export function isSubmissionCategory(value: string): value is SubmissionCategory {
  return (SUBMISSION_CATEGORIES as readonly string[]).includes(value);
}

export type SubmissionFormData = {
  participantName: string;
  participantEmail: string;
  country: string;
  profileUrl: string;
  projectName: string;
  shortDescription: string;
  problemSolved: string;
  category: SubmissionCategory | "";
  repositoryUrl: string;
  liveUrl: string;
  documentationUrl: string;
  demoVideoUrl: string;
  technologyStack: string;
  projectStatus: ProjectStatus | "";
};

export const EMPTY_SUBMISSION: SubmissionFormData = {
  participantName: "",
  participantEmail: "",
  country: "",
  profileUrl: "",
  projectName: "",
  shortDescription: "",
  problemSolved: "",
  category: "",
  repositoryUrl: "",
  liveUrl: "",
  documentationUrl: "",
  demoVideoUrl: "",
  technologyStack: "",
  projectStatus: "",
};
