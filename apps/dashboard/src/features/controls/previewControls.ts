export type PreviewMode = "approve" | "auto" | "guided";

export type PreviewPlatform = {
  readonly id: string;
  readonly name: string;
  readonly detail: string;
  readonly mode: PreviewMode;
};

export type ControlsSource = {
  readonly paused: boolean;
  readonly start: string;
  readonly cap: number;
  readonly dryRun: boolean;
  readonly platforms: readonly PreviewPlatform[];
};

export const PREVIEW_CAP_MIN = 1;
export const PREVIEW_CAP_MAX = 100;

// Invented Controls preview values. Home, the board, Profile and the job page never import this file.
export const PREVIEW_CONTROLS: ControlsSource = {
  paused: false,
  start: "09:00",
  cap: 12,
  dryRun: true,
  platforms: [
    { id: "greenhouse", name: "Greenhouse", detail: "The worker fills these forms.", mode: "approve" },
    { id: "ashby", name: "Ashby", detail: "Guided. You submit it yourself.", mode: "guided" },
    { id: "lever", name: "Lever", detail: "Guided. You submit it yourself.", mode: "guided" },
    { id: "workday", name: "Workday", detail: "Guided. You submit it yourself.", mode: "guided" },
  ],
};
