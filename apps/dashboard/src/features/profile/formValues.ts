// The profile as the form holds it, and the two ways between that and the contract's details. Every input is text. A
// field's path, such as experience[0].company, is the one the server names when it refuses a value.
import type { ProfileDetails } from "../../api/types.ts";

export type ListName = "experience" | "education" | "projects" | "certifications";

export type FieldSpec = {
  readonly key: string;
  readonly label: string;
  // A text box with one item on each line, or with free text.
  readonly multiline?: boolean;
  readonly type?: "email" | "tel" | "url";
  readonly autoComplete?: string;
};

export type Section =
  | { readonly kind: "fields"; readonly title: string; readonly fields: readonly FieldSpec[] }
  | {
      readonly kind: "list";
      readonly title: string;
      readonly list: ListName;
      readonly one: string;
      readonly fields: readonly FieldSpec[];
    };

const HIGHLIGHTS: FieldSpec = { key: "highlights", label: "Highlights, one per line", multiline: true };

export const SECTIONS: readonly Section[] = [
  {
    kind: "fields",
    title: "Contact",
    fields: [
      { key: "name", label: "Name", autoComplete: "name" },
      { key: "email", label: "Email", type: "email", autoComplete: "email" },
      { key: "phone", label: "Phone", type: "tel", autoComplete: "tel" },
      { key: "address.street", label: "Street", autoComplete: "street-address" },
      { key: "address.city", label: "City", autoComplete: "address-level2" },
      { key: "address.region", label: "State or region", autoComplete: "address-level1" },
      { key: "address.postalCode", label: "Postal code", autoComplete: "postal-code" },
      { key: "address.country", label: "Country", autoComplete: "country-name" },
    ],
  },
  {
    kind: "fields",
    title: "Links",
    fields: [
      { key: "linkedin", label: "LinkedIn", type: "url" },
      { key: "github", label: "GitHub", type: "url" },
      { key: "website", label: "Website", type: "url" },
    ],
  },
  { kind: "fields", title: "Summary", fields: [{ key: "summary", label: "Summary", multiline: true }] },
  {
    kind: "list",
    title: "Experience",
    list: "experience",
    one: "experience",
    fields: [
      { key: "company", label: "Company" },
      { key: "title", label: "Job title" },
      { key: "location", label: "Location" },
      { key: "start", label: "Start" },
      { key: "end", label: "End" },
      HIGHLIGHTS,
    ],
  },
  {
    kind: "list",
    title: "Education",
    list: "education",
    one: "education",
    fields: [
      { key: "school", label: "School" },
      { key: "degree", label: "Degree" },
      { key: "field", label: "Field of study" },
      { key: "start", label: "Start" },
      { key: "end", label: "End" },
    ],
  },
  {
    kind: "list",
    title: "Projects",
    list: "projects",
    one: "project",
    fields: [{ key: "name", label: "Project name" }, { key: "link", label: "Link", type: "url" }, HIGHLIGHTS],
  },
  { kind: "fields", title: "Skills", fields: [{ key: "skills", label: "Skills, one per line", multiline: true }] },
  {
    kind: "list",
    title: "Certifications",
    list: "certifications",
    one: "certification",
    fields: [
      { key: "name", label: "Certification name" },
      { key: "issuer", label: "Issuer" },
      { key: "date", label: "Date" },
    ],
  },
];

export type Fields = { readonly [key: string]: string };

// The key is the entry's identity on screen, so that removing one does not move another's text.
export type Entry = { readonly key: number; readonly fields: Fields };

export type FormValues = {
  readonly fields: Fields;
  readonly lists: { readonly [name in ListName]: readonly Entry[] };
};

let lastKey = 0;

export function newEntry(fields: Fields = {}): Entry {
  lastKey += 1;
  return { key: lastKey, fields };
}

const shown = (value: string | null): string => value ?? "";
const lines = (items: readonly string[]): string => items.join("\n");

export function emptyForm(): FormValues {
  return { fields: {}, lists: { experience: [], education: [], projects: [], certifications: [] } };
}

export function toForm(d: ProfileDetails): FormValues {
  return {
    fields: {
      name: shown(d.name),
      email: shown(d.email),
      phone: shown(d.phone),
      "address.street": shown(d.address.street),
      "address.city": shown(d.address.city),
      "address.region": shown(d.address.region),
      "address.postalCode": shown(d.address.postalCode),
      "address.country": shown(d.address.country),
      linkedin: shown(d.linkedin),
      github: shown(d.github),
      website: shown(d.website),
      summary: shown(d.summary),
      skills: lines(d.skills),
    },
    lists: {
      experience: d.experience.map((e) =>
        newEntry({
          company: shown(e.company),
          title: shown(e.title),
          location: shown(e.location),
          start: shown(e.start),
          end: shown(e.end),
          highlights: lines(e.highlights),
        }),
      ),
      education: d.education.map((e) =>
        newEntry({
          school: shown(e.school),
          degree: shown(e.degree),
          field: shown(e.field),
          start: shown(e.start),
          end: shown(e.end),
        }),
      ),
      projects: d.projects.map((p) =>
        newEntry({ name: shown(p.name), link: shown(p.link), highlights: lines(p.highlights) }),
      ),
      certifications: d.certifications.map((c) =>
        newEntry({ name: shown(c.name), issuer: shown(c.issuer), date: shown(c.date) }),
      ),
    },
  };
}

const text = (value: string | undefined): string | null => {
  const trimmed = (value ?? "").trim();
  return trimmed === "" ? null : trimmed;
};

const items = (value: string | undefined): readonly string[] =>
  (value ?? "").split("\n").map((line) => line.trim()).filter((line) => line !== "");

// Every entry is sent, a blank one too, so the server's field paths count as the form does. The server drops them.
export function toDetails({ fields: f, lists }: FormValues): ProfileDetails {
  return {
    name: text(f.name),
    email: text(f.email),
    phone: text(f.phone),
    address: {
      street: text(f["address.street"]),
      city: text(f["address.city"]),
      region: text(f["address.region"]),
      postalCode: text(f["address.postalCode"]),
      country: text(f["address.country"]),
    },
    linkedin: text(f.linkedin),
    github: text(f.github),
    website: text(f.website),
    summary: text(f.summary),
    skills: items(f.skills),
    experience: lists.experience.map(({ fields: e }) => ({
      company: text(e.company),
      title: text(e.title),
      location: text(e.location),
      start: text(e.start),
      end: text(e.end),
      highlights: items(e.highlights),
    })),
    education: lists.education.map(({ fields: e }) => ({
      school: text(e.school),
      degree: text(e.degree),
      field: text(e.field),
      start: text(e.start),
      end: text(e.end),
    })),
    projects: lists.projects.map(({ fields: p }) => ({
      name: text(p.name),
      link: text(p.link),
      highlights: items(p.highlights),
    })),
    certifications: lists.certifications.map(({ fields: c }) => ({
      name: text(c.name),
      issuer: text(c.issuer),
      date: text(c.date),
    })),
  };
}

// True when a reading found nothing at all.
export function isBlank(d: ProfileDetails): boolean {
  const { fields, lists } = toForm(d);
  return Object.values(fields).every((value) => value === "") && Object.values(lists).every((l) => l.length === 0);
}

export function fieldId(path: string): string {
  return `pf-${path.replace(/[^a-zA-Z0-9]+/g, "-").replace(/-$/, "")}`;
}

// `entry` and `field` are set for a field of a list entry. The entry's key stays with it when an earlier one is removed,
// which its index in the path does not.
export type FieldError = {
  readonly path: string;
  readonly message: string;
  readonly entry?: number;
  readonly field?: string;
};

export function tieToEntry(error: FieldError, { lists }: FormValues): FieldError {
  const match = /^(experience|education|projects|certifications)\[(\d+)\]\.(\w+)$/.exec(error.path);
  const field = match?.[3];
  if (match === null || field === undefined) return error;
  const entry = lists[match[1] as ListName][Number(match[2])]?.key;
  return entry === undefined ? error : { ...error, entry, field };
}

export function entryGone(error: FieldError | undefined, { lists }: FormValues): boolean {
  const key = error?.entry;
  return key !== undefined && !Object.values(lists).some((entries) => entries.some((entry) => entry.key === key));
}

// The server's `field: sentence`, as the control to move to. A line in a list box is that box, and a whole list is its
// Add button. Undefined when the message names no field.
export function fieldError(message: string): FieldError | undefined {
  const match = /^([a-zA-Z]+(?:\[\d+\])?(?:\.[a-zA-Z]+)?(?:\[\d+\])?): (.+)$/.exec(message);
  const path = match?.[1];
  const sentence = match?.[2];
  if (path === undefined || sentence === undefined) return undefined;
  if (["experience", "education", "projects", "certifications"].includes(path)) {
    return { path: `${path}.add`, message: sentence };
  }
  return { path: path.replace(/^skills\[\d+\]$/, "skills").replace(/(\.highlights)\[\d+\]$/, "$1"), message: sentence };
}
