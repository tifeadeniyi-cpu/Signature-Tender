/**
 * Published legal pages. Plain-language markdown subset rendered by components/legal-doc.tsx:
 * "## " / "### " headings, paragraphs, "- " bullets, "1. " numbered items, "| a | b |" tables, **bold**.
 * Changing these changes binding terms: update LAST_UPDATED and keep a copy of the previous version.
 */
export const LAST_UPDATED = 'December 12, 2026';
export const LEGAL_ADDRESS = '1922 Choate Pkwy, #135, Celina, TX 75009';
export const SUPPORT_EMAIL = 'support@signaturetender.com';

export interface LegalDoc { title: string; description: string; body: string }

const terms = `### 1. Who we are and what these terms cover

Signature Tender ("we", "us") is a Texas business. Our address is ${LEGAL_ADDRESS}. These terms apply to signaturetender.com, our apps and our API (together, the "Service"). By creating an account, sending a document or buying anything, you agree to them. If you use the Service for a business, you agree on its behalf and confirm you can.

### 2. The Service

The Service lets you upload a document, add signers and signature fields, send it for electronic signature, and download the completed document with a certificate of completion. People you send documents to ("Recipients") sign through a secure email link without an account and never pay. Signature Studio lets you design a handwritten-style signature and buy a download of it.

### 3. Your account

- You must be at least 18 and give accurate information.
- Keep your password and any two-step verification secure. You are responsible for activity on your account.
- Workspace owners control who joins their workspace and what members can do.

### 4. Prices and payment

- You pay per signing request, by prepaid credit pack, or by monthly plan, at the prices shown on our pricing page for your country when you buy. One signing request covers one document and up to five signers.
- Payments are processed by Stripe. We do not store full card numbers.
- Prices are shown and charged in your local currency where one is offered, otherwise in US dollars. Taxes are added where required.
- A credit is used when you send a request. If you cancel a sent request before any Recipient opens it, the credit is returned.
- Prepaid credits do not expire while your account is active. Credits have no cash value and cannot be transferred, except as our Refund and Cancellation Policy says.
- Monthly plans renew automatically each month until cancelled. Unused monthly requests do not roll over. Requests beyond your plan are charged at the plan's per-request rate.

### 5. Refunds and cancellation

Our Refund and Cancellation Policy is part of these terms.

### 6. Your documents

- You keep all rights in the documents you upload and the signatures applied to them. You give us only the permission needed to store, process, display, send and deliver them to provide the Service.
- You are responsible for the content you send and for having the right to send it and to ask others to sign it.
- We do not read your documents except to provide the Service, keep it secure, comply with law, or when you ask us to help.

### 7. Acceptable use

You may not use the Service to: break any law; send fraudulent, deceptive or forged documents; impersonate anyone; send spam or unsolicited mass requests; upload malware; harass anyone; or try to break, overload or reverse-engineer the Service. We may suspend accounts that do.

### 8. Electronic signatures and legal effect

The Service provides tools and an evidence record (audit trail and certificate). Whether a particular electronic signature is valid or enforceable for a particular document and place depends on the law that applies to it. Some documents (for example wills, some property deeds and court documents) may need a wet-ink signature, witnesses or a notary. We do not give legal advice.

### 9. Availability and changes

We work to keep the Service available but do not promise it will be uninterrupted or error-free. We may change or improve features. We will give reasonable notice of changes that materially reduce what you paid for.

### 10. Disclaimers

Except as stated in these terms, the Service is provided "as is". To the extent the law allows, we disclaim implied warranties of merchantability, fitness for a particular purpose and non-infringement. Nothing here limits rights you have under consumer law that cannot be waived.

### 11. Limitation of liability

To the extent the law allows, we are not liable for indirect, incidental, special or consequential losses, or lost profits or data. Our total liability for any claim is limited to the greater of what you paid us in the 12 months before the claim or US$100. This does not limit liability that cannot be limited by law.

### 12. Ending your account

You can close your account at any time. We may suspend or close accounts that breach these terms. After closing, completed documents are kept for the retention period in our Privacy Policy so you or your Recipients can retrieve them, unless you ask us to delete them earlier where we can.

### 13. Governing law

These terms are governed by the laws of the State of Texas, USA, and disputes go to the state or federal courts in Texas, except that if you are a consumer in another country, you keep the protections and the right to bring claims in the courts of where you live that your local law gives you.

### 14. Changes to these terms

We will post changes here and update the date above. For material changes we will email account holders at least 14 days before they take effect.

### 15. Contact

${SUPPORT_EMAIL} · Signature Tender, ${LEGAL_ADDRESS}`;

const refunds = `We want you to pay only for what you use. This policy explains when we refund and how to cancel. To ask for a refund, email ${SUPPORT_EMAIL} from your account's email address with the date and amount of the charge.

| What you bought | Refund |
| --- | --- |
| Single signing request | No refund once sent. If you cancel before any Recipient opens it, the credit returns to your account. |
| Credit pack (5, 10, 25 or 100) | Full refund within 14 days of purchase if no credit from the pack has been used. After that, unused credits stay on your account. |
| Monthly plan | Cancel any time in Billing. You keep access until the end of the month you paid for. No refund for part of a month. |
| Signature Studio download | No refund once downloaded, unless the file is defective and we cannot fix it. |
| Duplicate or mistaken charge | Always refunded in full. |
| Request that failed because of a problem on our side | Credit restored, or the charge refunded if you prefer. |

Refunds go back to the original payment method, usually within 5 to 10 business days, in the currency you paid. If a refunded purchase earned a referral reward, the unused part of that reward is removed.

If you live in the UK, the EEA or Australia, you also have the rights your consumer law gives you, and nothing in this policy limits them.

If you dispute a charge with your bank before contacting us, we may suspend the account while the dispute is open.`;

const privacy = `Signature Tender is responsible for the personal information described here. For documents a customer sends, the customer decides what is in them and who signs; we process that content on the customer's behalf.

### What we collect

| Category | Examples | Why |
| --- | --- | --- |
| Account | Name, email, password (stored hashed), workspace and team details | To run your account |
| Documents and signatures | Files you upload, fields, signatures, initials, signed copies | To provide the signing service |
| Recipients | Name and email of the people you send documents to, their signatures | To send, sign and deliver documents |
| Evidence record | Time stamps, IP address, browser and device details, document hash | To create the audit trail and certificate of completion |
| Billing | Billing country, plan, purchases. Card details are handled by Stripe, not stored by us | To charge and keep financial records |
| Support | Messages you send us | To help you |
| Website and ads | Pages visited, ad clicks, and whether a visit led to a purchase | To measure and improve our advertising |

We do not sell personal information, and we do not use document contents or signatures for advertising.

### Advertising and cookies

Our public marketing pages and the payment confirmation page use the Google tag to measure which ads lead to purchases. It is never loaded on signing links, documents or inside the app. We send Google only the purchase amount, currency and an order reference, never names, emails or document details. In the UK and EEA, advertising cookies are off by default.

### Service providers

| Provider | What they do |
| --- | --- |
| Vercel | Hosts the website and app |
| Neon | Database hosting (United States) |
| Cloud file storage | Encrypted storage for uploaded and signed files |
| Stripe | Payments |
| Resend | Sending emails such as signing invitations and receipts |
| Google | Advertising measurement (Google Ads) |

We share information otherwise only when the law requires it, to protect people or the Service, or in a sale or merger of the business, with notice to you.

### How long we keep it

- Completed agreements and their evidence records: about 7 years by default, so they can be relied on later. A workspace can choose a shorter period of at least 1 year.
- Deleted drafts: recoverable for 30 days, then removed.
- Billing records: as long as tax law requires.
- Account information: while your account is open, then as needed for the above.

### Your rights

You can access, correct, download or delete your information, and object to some uses, by emailing ${SUPPORT_EMAIL}. Recipients of a document should contact the sender first, since the sender controls that document; we will help where we can. Depending on where you live (for example under UK GDPR, Canada's PIPEDA, Australia's Privacy Act, or US state laws such as California's), you may have further rights and can complain to your data protection authority.

### International transfers

We store data in the United States. When we transfer data from the UK, EEA, Canada or Australia, we use the safeguards those laws require.

### Security

We encrypt data in transit, restrict access to staff who need it, keep an audit log, and use two-step verification for administrators. Signed documents carry a cryptographic hash so changes can be detected.

### Children

The Service is not for anyone under 18.

### Contact

${SUPPORT_EMAIL} · Signature Tender, ${LEGAL_ADDRESS}`;

const esign = `Shown to every signer before they sign. By selecting "I agree" you consent to receive, review and sign this document electronically through Signature Tender.

1. **Your choice.** You may ask the sender for a paper copy or to sign on paper instead. Contact the sender directly; we cannot change their process. The sender decides whether any fee applies.
2. **What you agree to.** Your electronic signature on this document has the same effect as a handwritten signature to the extent the law allows, including under the US ESIGN Act and the Uniform Electronic Transactions Act, the UK Electronic Communications Act 2000, Canadian provincial electronic commerce laws, and Australia's Electronic Transactions Acts.
3. **Scope.** This consent covers this document and its signing notices only.
4. **Withdrawing consent.** You can decline to sign at any time before you finish, using "Decline" on the signing page. Withdrawing does not undo signatures already completed.
5. **What you need.** A device with a current web browser, an email address, and a way to view and save PDF files. You can download the completed document and its certificate of completion when everyone has signed.
6. **Keeping your email current.** Tell the sender if your email address changes.
7. **Records.** We record the time, IP address and device details of each signing step to create the audit trail. The completed document and certificate are kept as described in our Privacy Policy.

Some documents cannot be signed electronically in some places (for example wills, certain real-estate deeds, court orders and some notices). The sender is responsible for choosing electronic signature only where it is allowed.`;

export const LEGAL_DOCS: Record<string, LegalDoc> = {
  terms: { title: 'Terms of Service', description: 'The terms for using Signature Tender.', body: terms },
  privacy: { title: 'Privacy Policy', description: 'What Signature Tender collects, why, and your rights.', body: privacy },
  refunds: { title: 'Refund and Cancellation Policy', description: 'When Signature Tender refunds and how to cancel.', body: refunds },
  'esign-disclosure': { title: 'Electronic Signature Disclosure and Consent', description: 'Your consent to sign electronically with Signature Tender.', body: esign },
};
