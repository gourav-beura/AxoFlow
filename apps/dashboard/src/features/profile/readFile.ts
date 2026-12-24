// The checks on a chosen file that need no server, and its bytes as base64 for the request body.

export const MAX_FILE_BYTES = 5 * 1024 * 1024;

export type ChosenFile = Blob & { readonly name: string };

// Why a file is not sent, or undefined when it may be.
export function fileProblem(file: ChosenFile): string | undefined {
  if (file.type !== "application/pdf" && !/\.pdf$/i.test(file.name)) return "Choose a PDF file.";
  if (file.size === 0) return "This file is empty.";
  if (file.size > MAX_FILE_BYTES) return "This file is larger than 5 MB.";
  return undefined;
}

export async function toBase64(file: Blob): Promise<string> {
  const bytes = new Uint8Array(await file.arrayBuffer());
  let binary = "";
  // In pieces, because a call takes only so many arguments.
  for (let start = 0; start < bytes.length; start += 0x8000) {
    binary += String.fromCharCode(...bytes.subarray(start, start + 0x8000));
  }
  return btoa(binary);
}
