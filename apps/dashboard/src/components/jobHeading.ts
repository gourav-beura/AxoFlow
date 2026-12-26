export function jobHeading(job: {
  company: string | null;
  title: string | null;
  platform: string;
}): string {
  const parts = [job.company, job.title].filter((part): part is string => part !== null);
  return parts.length > 0 ? parts.join(" · ") : job.platform;
}
