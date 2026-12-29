# Sign for Yourself wizard (staging)

Four pages at `/app/sign/self` behind `app_v2_enabled`: Upload Document → Add Signature → Review &
Sign → Complete. With the flag off, `/app/documents/new?self=1` keeps the earlier flow.

## How it works

- **One draft per document** (`self_sign_sessions`, migration 0049): placements, values and the
  chosen signature/initials appearance. Only the signer can read it (it holds their artwork).
  Autosave is debounced and uses a revision number, so a second tab cannot overwrite newer work.
- **Upload**: PDF, JPG or PNG (images become a PDF in the browser), drag and drop, camera scan
  (several photos, rotate, remove, retake), My Documents (your own unsent drafts), the Signature
  Tender Library (a new copy; the template is untouched) and Google Drive when connected. The size
  limit shown is the configured one. Corrupt, password-protected and non-document files are refused.
- **Add Signature**: the real PDF with thumbnails, zoom, fit-to-width and full screen; Signature,
  Initials, Date, Name, Text and Checkmark fields placed by click or "Place on page", moved by drag
  or arrow keys, resized, deleted, undo/redo. Positions are stored as page fractions. The
  appearance comes from the signing page's own creator (Type, Draw, Upload, and Saved for
  Signature Studio designs the person owns); premium Studio designs are never required.
- **Continue** writes the placements to the document. Editing them later sends you back through
  Continue, so Review always shows what will be signed.
- **Review & Sign**: every page with the marks in place; Action Required list with links; document
  summary; signer details (account email and verification, not a claim of legal identity); field
  completion counted from the real fields; review confirmation; the electronic records disclosure
  with an unticked consent box; the specialized-documents confirmation; cost choices.
- **Sign Document** creates a one-signer signing request and runs the platform's normal path:
  signing session, recorded consent, adopted marks, completion with the server time, finalization
  (signed PDF, SHA-256, certificate, audit events). A second click or a retry never signs twice.
  If finalizing fails, the signature stays recorded and Complete offers a safe retry.
- **Complete** appears only once the request is completed and the signed PDF exists. Download,
  Documents, audit (Activity tab), certificate and Share Copy (copies the in-app link; nobody is
  emailed). A completed draft cannot be reopened for editing.

## Cost

- Complimentary workspaces sign free.
- Pay Per Use: the existing approved $0.99 Stripe payment (test mode on staging). Checkout returns
  to Review & Sign; signing happens only after the webhook confirms payment.
- Document Credits (staging, `universal_document_credits_enabled`): the `self-sign` service cost
  from Founder Admin → Document Credits. Baseline 99 credits ($0.99 reference value), marked
  **proposed**. Credits are reserved before signing and redeemed once, after the signature is
  recorded.
- When real signing is off (`production_signing`/`payments`), the wizard signs in test mode and the
  result is marked as a test.

## Known limitations

- Word (DOCX/DOC) files are not accepted yet; conversion arrives with the Document Tools phase.
- Scans can be rotated, removed and retaken; free-form cropping is not built.
- Cloud Storage is Google Drive only (Dropbox and OneDrive are not connected).
- Resume appears on the Sign for Yourself start page; it is not yet on Home or Documents.
- If someone chooses credits and abandons before signing, the reservation stays held for that
  document until it is signed.
- The disclosure and specialized-document texts are still the drafts awaiting attorney review.
