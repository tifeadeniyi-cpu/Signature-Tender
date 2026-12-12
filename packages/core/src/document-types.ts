/** Document categories. Kept in their own file so browser code can import them without the server. */
export const DOCUMENT_TYPES = [
  { value: 'agreement', label: 'Agreement' },
  { value: 'contract', label: 'Contract' },
  { value: 'nda', label: 'NDA' },
  { value: 'release', label: 'Release' },
  { value: 'split_sheet', label: 'Split Sheet' },
  { value: 'booking', label: 'Booking' },
  { value: 'employment', label: 'Employment' },
  { value: 'other', label: 'Other' },
] as const;
