// What Home and the job page call each step of an open fill (docs/adr/0064-fill-the-whole-form.md).
export const STEPS: { readonly [step: string]: string | undefined } = {
  reading: "Reading the form",
  writing: "Writing the answers",
  waiting_for_letter: "Waiting for your cover letter",
  filling: "Filling the form",
  checking: "Checking the answers",
};
