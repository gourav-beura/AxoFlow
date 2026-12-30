export type PreviewReply = {
  readonly id: string;
  readonly company: string;
  readonly subject: string;
  readonly time: string;
  readonly unread: boolean;
  readonly body: string;
};

export type PreviewBot = {
  readonly name: string;
  readonly detail: string;
};

// Invented Today preview values. Real counts never read these, and Home, the board, Profile and the job page never
// import this file.
export const PREVIEW_REPLIES: readonly PreviewReply[] = [
  {
    id: "preview-reply-1",
    company: "Cedar Analytics",
    subject: "Thanks for applying",
    time: "9:14 AM",
    unread: true,
    body: "We have your application and will write again this week.",
  },
  {
    id: "preview-reply-2",
    company: "Harbor Notes",
    subject: "Interview times",
    time: "Yesterday",
    unread: false,
    body: "Could you share two times that work for a first call?",
  },
];

export const PREVIEW_BOTS: readonly PreviewBot[] = [
  { name: "Scout", detail: "Judges new jobs" },
  { name: "Writer", detail: "Drafts answers" },
  { name: "Reviewer", detail: "Checks each brief" },
  { name: "Tracker", detail: "Follows replies" },
];

export const PREVIEW_WEEK = [2, 4, 3, 5, 1, 0, 3] as const;
export const PREVIEW_APPLIED_TODAY = 3;
export const PREVIEW_CAP = 12;
export const PREVIEW_DIGEST =
  "Preview digest: 3 sample applications today, 1 sample reply to read, and the next sample run tomorrow at 9:00 AM.";
export const PREVIEW_COMPANIES: readonly string[] = PREVIEW_REPLIES.map((reply) => reply.company);
