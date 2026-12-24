/** Files that can be uploaded, by the extension of their name. */
export const FILE_EXTENSIONS = [
  'docx',
  'xlsx',
  'pptx',
  'pdf',
  'csv',
  'tsv',
  'md',
  'markdown',
  'txt',
  'html',
  'htm',
  'png',
  'jpg',
  'jpeg',
  'webp',
  'gif',
];

/** Why a file was refused or could not be read, or what is missing from it. The console words them in its language. */
export const FILE_PROBLEMS = {
  unsupported: 'This kind of file is not supported',
  old_office: 'This is an old Office format. Save it as .docx, .xlsx or .pptx and upload that',
  mismatch: 'The content of this file does not match its name',
  encrypted: 'This file is protected with a password. Remove the password and upload it again',
  damaged: 'This file cannot be read, it may be damaged. Save a new copy with the program it was made with',
  too_large: 'There is too much in this file to read. Split it into smaller ones',
  empty: 'This file has no text',
  image_too_large: 'This image is too large. Save it smaller, or as JPG or PNG',
  reader: 'The file reader could not be started, please try again later',
  no_vision: 'This is an image or a scan. Connect a model that reads images, then upload it again',
  no_tokens:
    "Today's tokens for preparing the knowledge base are used up. Upload it again tomorrow, or raise the limit",
  queue_full: 'Many images are waiting to be read. Upload this one a little later',
  model: 'The model could not read it. Check that it can read images, then upload it again',
  nothing_seen: 'The model found nothing to read in it',
  interrupted: 'The server was restarted while reading. Upload it again',
  cut: 'The file is very long. Only the first part was added',
  scans_cut: 'Only the first 50 scanned pages were read',
  scans_skipped: 'Scanned pages were left out. Connect a model that reads images, then upload it again',
  blurry: 'This is not sharp enough, so the numbers in it were left out. Upload a sharper picture or scan',
  pages_missing: 'Some pages could not be read. Upload it again to retry',
  formulas: 'Some formulas have no result yet. Open the file in Excel, save it, and upload it again',
} as const;
export type FileProblem = keyof typeof FILE_PROBLEMS;
