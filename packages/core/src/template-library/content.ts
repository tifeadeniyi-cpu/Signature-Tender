/**
 * The Signature Tender starter template library. Every entry is written for this product with
 * fictional, general-purpose wording (nothing copied from third-party forms). Each one becomes a
 * real PDF (see generate.ts) with fill-in "Key Terms", signer roles and placed signing fields.
 *
 * These are starting points, not legal advice: every template carries a review notice, and
 * jurisdiction-sensitive ones say so.
 */

export type VariableType =
  | 'text'
  | 'long_text'
  | 'number'
  | 'currency'
  | 'date'
  | 'email'
  | 'phone'
  | 'dropdown'
  | 'checkbox'
  | 'address';

export interface TemplateVariable {
  key: string;
  label: string;
  type: VariableType;
  required: boolean;
  placeholder?: string;
  defaultValue?: string;
  options?: string[];
}

export interface LibraryRole {
  key: string;
  label: string;
  /** 'signer' signs; 'approver' approves; 'cc' only receives a copy. */
  role: 'signer' | 'approver' | 'cc';
}

export interface LibraryEntry {
  slug: string;
  title: string;
  description: string;
  category: string;
  subcategory: string;
  tags: string[];
  documentType: string;
  /** Plain-language jurisdiction note shown with the template. */
  jurisdiction: string;
  roles: LibraryRole[];
  signingOrder: boolean;
  variables: TemplateVariable[];
  sections: { heading: string; body: string[] }[];
}

export const LIBRARY_CONTENT_VERSION = 1;

export const REVIEW_NOTICE =
  'This template is a general starting point from Signature Tender. It is not legal advice and may not suit every situation, country or state. Have it reviewed by a qualified professional before relying on it.';

const GENERAL = 'General use (English). Laws differ by country and state: review before use.';
const JURIS =
  'Jurisdiction-sensitive. Rules on this kind of agreement vary by country and state: have it reviewed locally.';

const v = (
  key: string,
  label: string,
  type: VariableType = 'text',
  required = true,
  extra: Partial<TemplateVariable> = {},
): TemplateVariable => ({ key, label, type, required, ...extra });

const twoParty = (a: string, b: string): LibraryRole[] => [
  { key: a.toLowerCase().replace(/\s+/g, '_'), label: a, role: 'signer' },
  { key: b.toLowerCase().replace(/\s+/g, '_'), label: b, role: 'signer' },
];

/** Closing clauses most agreements share. */
const boilerplate = (law = 'Governing Law'): { heading: string; body: string[] }[] => [
  {
    heading: law,
    body: [
      'This document is governed by the laws of the place named in the Key Terms as the governing law. If no place is named, the parties will agree on one in writing.',
    ],
  },
  {
    heading: 'Entire Agreement',
    body: [
      'This document, including the Key Terms, is the whole agreement between the parties on its subject and replaces earlier discussions about it. Changes must be in writing and signed by both parties.',
      'If any part of this document cannot be enforced, the rest stays in effect. Electronic signatures on this document have the same effect as handwritten ones where the law allows.',
    ],
  },
];

const contract = (
  e: Omit<LibraryEntry, 'documentType' | 'signingOrder' | 'jurisdiction'> &
    Partial<Pick<LibraryEntry, 'documentType' | 'signingOrder' | 'jurisdiction'>>,
): LibraryEntry => ({ documentType: 'contract', signingOrder: false, jurisdiction: GENERAL, ...e });

export const LIBRARY: LibraryEntry[] = [
  // ---------------- Contracts
  contract({
    slug: 'sales-agreement',
    title: 'Sales Agreement',
    description:
      'A configurable agreement for a sale of goods or services, with editable commercial terms and designated signature fields.',
    category: 'Contracts',
    subcategory: 'Sales Agreements',
    tags: ['sale', 'goods', 'purchase', 'commercial'],
    roles: twoParty('Seller', 'Buyer'),
    variables: [
      v('seller_name', 'Seller Name'),
      v('buyer_name', 'Buyer Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('items', 'Goods or Services Sold', 'long_text'),
      v('price', 'Total Price', 'currency'),
      v('payment_terms', 'Payment Terms', 'dropdown', true, {
        options: ['Due on signing', 'Net 15', 'Net 30', 'Two instalments'],
      }),
      v('delivery_date', 'Delivery Date', 'date', false),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Sale',
        body: [
          'The Seller agrees to sell, and the Buyer agrees to buy, the goods or services described in the Key Terms for the Total Price.',
        ],
      },
      {
        heading: 'Payment',
        body: [
          'The Buyer will pay the Total Price according to the Payment Terms. Late amounts may be charged at the rate the parties agree in writing.',
        ],
      },
      {
        heading: 'Delivery and Acceptance',
        body: [
          'The Seller will deliver by the Delivery Date where one is given. The Buyer will inspect on delivery and report any problem in writing within seven days, or the delivery is treated as accepted.',
        ],
      },
      {
        heading: 'Ownership and Risk',
        body: [
          'Ownership passes to the Buyer when the Total Price is paid in full. Risk of loss passes on delivery.',
        ],
      },
      {
        heading: 'Warranty',
        body: [
          'The Seller confirms it has the right to sell the goods or services and that they will match the description in the Key Terms.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'consulting-agreement',
    title: 'Consulting Agreement',
    description:
      'Engage a consultant for defined advisory work, with fees, timing and confidentiality set out clearly.',
    category: 'Contracts',
    subcategory: 'Consulting Agreements',
    tags: ['consultant', 'advisory', 'services', 'fees'],
    roles: twoParty('Client', 'Consultant'),
    variables: [
      v('client_name', 'Client Name'),
      v('consultant_name', 'Consultant Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('services', 'Service Description', 'long_text'),
      v('fee', 'Fee', 'currency'),
      v('fee_basis', 'Fee Basis', 'dropdown', true, {
        options: ['Per hour', 'Per day', 'Fixed fee', 'Monthly retainer'],
      }),
      v('end_date', 'End Date', 'date', false),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Services',
        body: [
          'The Consultant will provide the services described in the Key Terms with reasonable skill and care.',
        ],
      },
      {
        heading: 'Fees and Expenses',
        body: [
          'The Client will pay the Fee on the Fee Basis. Expenses are reimbursed only when approved in writing in advance.',
        ],
      },
      {
        heading: 'Independent Consultant',
        body: [
          'The Consultant is independent and is not an employee. The Consultant is responsible for their own taxes and insurance.',
        ],
      },
      {
        heading: 'Confidentiality',
        body: [
          'Each party will keep the other party’s non-public information confidential and use it only for this engagement.',
        ],
      },
      {
        heading: 'Term and Ending',
        body: [
          'This agreement runs from the Effective Date until the End Date, if one is given. Either party may end it with fourteen days’ written notice; fees for work done are still payable.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'independent-contractor-agreement',
    title: 'Independent Contractor Agreement',
    description:
      'Set out the work, payment and independent status of a contractor engaged for a project.',
    category: 'Contracts',
    subcategory: 'Contractor Agreements',
    tags: ['contractor', 'freelance', '1099', 'project'],
    jurisdiction: JURIS,
    roles: twoParty('Company', 'Contractor'),
    variables: [
      v('company_name', 'Company Name'),
      v('contractor_name', 'Contractor Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('project_name', 'Project Name'),
      v('scope', 'Scope of Work', 'long_text'),
      v('rate', 'Payment Amount', 'currency'),
      v('contact_email', 'Contractor Contact Email', 'email'),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Work',
        body: [
          'The Contractor will complete the Scope of Work for the named Project. The Contractor decides how and when the work is done, within any agreed deadlines.',
        ],
      },
      {
        heading: 'Payment',
        body: [
          'The Company will pay the Payment Amount within thirty days of receiving a correct invoice.',
        ],
      },
      {
        heading: 'Independent Status',
        body: [
          'The Contractor is not an employee, and nothing here creates an employment relationship. Classification rules differ between places; the parties should check the rules that apply to them.',
        ],
      },
      {
        heading: 'Work Product',
        body: [
          'When paid in full, the Company owns the work product created specifically for the Project, except for the Contractor’s pre-existing materials, which the Company may use as part of the work product.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'service-agreement',
    title: 'Service Agreement',
    description:
      'A general agreement for ongoing or one-off services, with service levels and payment terms.',
    category: 'Contracts',
    subcategory: 'Service Agreements',
    tags: ['services', 'provider', 'customer'],
    roles: twoParty('Customer', 'Provider'),
    variables: [
      v('customer_name', 'Customer Name'),
      v('provider_name', 'Provider Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('services', 'Service Description', 'long_text'),
      v('fee', 'Service Fee', 'currency'),
      v('billing', 'Billing Frequency', 'dropdown', true, {
        options: ['One time', 'Weekly', 'Monthly', 'Quarterly'],
      }),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Services',
        body: [
          'The Provider will perform the services in the Key Terms in a professional and timely way.',
        ],
      },
      {
        heading: 'Fees',
        body: [
          'The Customer will pay the Service Fee at the Billing Frequency. Invoices are due within fifteen days unless agreed otherwise in writing.',
        ],
      },
      {
        heading: 'Customer Responsibilities',
        body: [
          'The Customer will give the Provider the access and information reasonably needed to perform the services.',
        ],
      },
      {
        heading: 'Ending the Agreement',
        body: [
          'Either party may end this agreement with thirty days’ written notice, or straight away if the other party seriously breaches it and does not fix the breach within ten days of notice.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'basic-purchase-agreement',
    title: 'Basic Purchase Agreement',
    description:
      'A short agreement for buying a specific item, with price, condition and handover recorded.',
    category: 'Contracts',
    subcategory: 'Sales Agreements',
    tags: ['purchase', 'item', 'bill of sale'],
    roles: twoParty('Seller', 'Buyer'),
    variables: [
      v('seller_name', 'Seller Name'),
      v('buyer_name', 'Buyer Name'),
      v('item', 'Item Description', 'long_text'),
      v('price', 'Purchase Price', 'currency'),
      v('handover_date', 'Handover Date', 'date'),
      v('condition', 'Condition', 'dropdown', true, {
        options: ['New', 'Used — as described', 'Used — as is'],
      }),
    ],
    sections: [
      {
        heading: 'Purchase',
        body: [
          'The Seller sells the Item to the Buyer for the Purchase Price, to be handed over on the Handover Date.',
        ],
      },
      {
        heading: 'Condition',
        body: [
          'The Item is sold in the Condition stated in the Key Terms. The Buyer has had the chance to inspect it.',
        ],
      },
      {
        heading: 'Title',
        body: ['The Seller confirms they own the Item and that it is free of claims by others.'],
      },
      ...boilerplate(),
    ],
  }),

  // ---------------- Agreements
  contract({
    slug: 'mutual-nda',
    title: 'Non-Disclosure Agreement (NDA)',
    description:
      'A mutual confidentiality agreement for sharing non-public information while exploring a relationship.',
    category: 'Agreements',
    subcategory: 'Confidentiality',
    tags: ['nda', 'confidentiality', 'mutual'],
    documentType: 'nda',
    roles: twoParty('First Party', 'Second Party'),
    variables: [
      v('party_a', 'First Party Name'),
      v('party_b', 'Second Party Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('purpose', 'Purpose of Sharing', 'long_text'),
      v('years', 'Confidentiality Period (years)', 'number', true, { defaultValue: '2' }),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Confidential Information',
        body: [
          'Confidential Information is any non-public information one party shares with the other for the Purpose, in any form, that a reasonable person would treat as confidential.',
        ],
      },
      {
        heading: 'Obligations',
        body: [
          'Each party will use the other’s Confidential Information only for the Purpose, protect it with reasonable care, and share it only with people who need it and are bound to keep it confidential.',
        ],
      },
      {
        heading: 'Exclusions',
        body: [
          'These obligations do not apply to information that is public through no fault of the receiving party, was already known to it, is independently developed, or must be disclosed by law (after notice where allowed).',
        ],
      },
      {
        heading: 'Duration and Return',
        body: [
          'These obligations last for the Confidentiality Period. On request, each party will return or destroy the other’s Confidential Information.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'personal-agreement',
    title: 'Personal Agreement',
    description:
      'A plain-language agreement between two people, such as a shared purchase or an arrangement between friends.',
    category: 'Personal',
    subcategory: 'Personal Agreements',
    tags: ['personal', 'friends', 'arrangement'],
    documentType: 'other',
    roles: twoParty('First Person', 'Second Person'),
    variables: [
      v('person_a', 'First Person Name'),
      v('person_b', 'Second Person Name'),
      v('date', 'Date', 'date'),
      v('arrangement', 'What Is Agreed', 'long_text'),
      v('amount', 'Amount Involved', 'currency', false),
    ],
    sections: [
      {
        heading: 'Agreement',
        body: ['The two people named in the Key Terms agree to the arrangement described there.'],
      },
      {
        heading: 'Money',
        body: [
          'If an Amount is stated, it will be paid or shared as described in the arrangement.',
        ],
      },
      { heading: 'Changes', body: ['Changes must be written down and signed by both people.'] },
    ],
  }),
  contract({
    slug: 'partnership-agreement',
    title: 'Partnership Agreement',
    description:
      'Record how two partners share contributions, decisions and profits in a joint business.',
    category: 'Business',
    subcategory: 'Partnerships',
    tags: ['partnership', 'business', 'profit share'],
    jurisdiction: JURIS,
    roles: twoParty('Partner A', 'Partner B'),
    variables: [
      v('partner_a', 'Partner A Name'),
      v('partner_b', 'Partner B Name'),
      v('business_name', 'Business Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('contributions', 'Contributions', 'long_text'),
      v('split', 'Profit Split (A / B %)', 'text', true, { placeholder: '50 / 50' }),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'The Partnership',
        body: ['The Partners agree to run the named Business together from the Effective Date.'],
      },
      {
        heading: 'Contributions',
        body: ['Each Partner will make the Contributions listed in the Key Terms.'],
      },
      {
        heading: 'Profits and Losses',
        body: [
          'Profits and losses are shared according to the Profit Split unless the Partners agree otherwise in writing.',
        ],
      },
      {
        heading: 'Decisions',
        body: [
          'Day-to-day decisions may be made by either Partner. Decisions over an amount the Partners agree, new partners, and ending the Business need both Partners’ written agreement.',
        ],
      },
      {
        heading: 'Leaving',
        body: [
          'A Partner who wishes to leave will give sixty days’ written notice. The Partners will then agree a fair value for the leaving Partner’s share.',
        ],
      },
      ...boilerplate(),
    ],
  }),

  // ---------------- Business
  contract({
    slug: 'business-proposal',
    title: 'Business Proposal',
    description:
      'Present a proposal with scope, timeline and price, and capture the client’s acceptance.',
    category: 'Business',
    subcategory: 'Proposals',
    tags: ['proposal', 'scope', 'quote'],
    documentType: 'agreement',
    roles: [
      { key: 'client', label: 'Client', role: 'signer' },
      { key: 'company', label: 'Company', role: 'signer' },
    ],
    variables: [
      v('company_name', 'Company Name'),
      v('client_name', 'Client Name'),
      v('project_name', 'Project Name'),
      v('summary', 'Proposal Summary', 'long_text'),
      v('price', 'Proposed Price', 'currency'),
      v('valid_until', 'Valid Until', 'date'),
    ],
    sections: [
      {
        heading: 'Overview',
        body: [
          'The Company proposes to deliver the Project for the Client as summarized in the Key Terms.',
        ],
      },
      {
        heading: 'Approach and Timeline',
        body: [
          'Work begins after this proposal is accepted. Milestones and dates will be confirmed in a kickoff meeting.',
        ],
      },
      {
        heading: 'Investment',
        body: [
          'The Proposed Price covers the work described. Changes in scope will be quoted separately before any extra work begins.',
        ],
      },
      {
        heading: 'Acceptance',
        body: ['This proposal is open until the Valid Until date. Signing below accepts it.'],
      },
    ],
  }),
  contract({
    slug: 'vendor-agreement',
    title: 'Vendor Agreement',
    description:
      'Agree supply terms with a vendor: what is supplied, prices, ordering and quality.',
    category: 'Business',
    subcategory: 'Vendors',
    tags: ['vendor', 'supplier', 'procurement'],
    roles: twoParty('Company', 'Vendor'),
    variables: [
      v('company_name', 'Company Name'),
      v('vendor_name', 'Vendor Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('supplies', 'Goods or Services Supplied', 'long_text'),
      v('pricing', 'Pricing', 'long_text'),
      v('payment_terms', 'Payment Terms', 'dropdown', true, {
        options: ['Net 15', 'Net 30', 'Net 45', 'Net 60'],
      }),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Supply',
        body: [
          'The Vendor will supply the goods or services in the Key Terms when the Company places orders in writing.',
        ],
      },
      {
        heading: 'Pricing and Payment',
        body: [
          'Prices are as listed in the Key Terms and may change only with thirty days’ written notice. The Company will pay correct invoices according to the Payment Terms.',
        ],
      },
      {
        heading: 'Quality',
        body: [
          'Supplies must meet the agreed description and any reasonable quality standards the Company shares in advance.',
        ],
      },
      {
        heading: 'Term',
        body: [
          'This agreement runs for one year from the Effective Date and renews yearly unless either party gives sixty days’ written notice.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'statement-of-work',
    title: 'Statement of Work',
    description:
      'Define deliverables, milestones and acceptance for one project under an existing agreement.',
    category: 'Business',
    subcategory: 'Projects',
    tags: ['sow', 'deliverables', 'milestones'],
    documentType: 'contract',
    roles: twoParty('Client', 'Provider'),
    variables: [
      v('client_name', 'Client Name'),
      v('provider_name', 'Provider Name'),
      v('project_name', 'Project Name'),
      v('deliverables', 'Deliverables', 'long_text'),
      v('start_date', 'Start Date', 'date'),
      v('end_date', 'Target Completion Date', 'date'),
      v('fee', 'Project Fee', 'currency'),
    ],
    sections: [
      {
        heading: 'Scope',
        body: [
          'The Provider will deliver the Deliverables for the named Project between the Start Date and the Target Completion Date.',
        ],
      },
      {
        heading: 'Acceptance',
        body: [
          'The Client will review each deliverable within five business days and either accept it or list the changes needed.',
        ],
      },
      {
        heading: 'Fees',
        body: [
          'The Project Fee is payable as agreed between the parties. Extra work needs a written change request signed by both.',
        ],
      },
    ],
  }),
  contract({
    slug: 'project-acceptance-form',
    title: 'Project Acceptance Form',
    description: 'Confirm that a project or deliverable has been completed and accepted.',
    category: 'Business',
    subcategory: 'Projects',
    tags: ['acceptance', 'sign-off', 'completion'],
    documentType: 'other',
    roles: [
      { key: 'client', label: 'Client', role: 'signer' },
      { key: 'project_lead', label: 'Project Lead', role: 'signer' },
    ],
    variables: [
      v('client_name', 'Client Name'),
      v('project_name', 'Project Name'),
      v('completed_on', 'Completion Date', 'date'),
      v('deliverables', 'Deliverables Accepted', 'long_text'),
      v('notes', 'Notes', 'long_text', false),
    ],
    sections: [
      {
        heading: 'Acceptance',
        body: [
          'By signing, the Client confirms the Deliverables listed in the Key Terms were completed on the Completion Date and are accepted.',
        ],
      },
      {
        heading: 'Notes',
        body: ['Any notes recorded in the Key Terms form part of this acceptance.'],
      },
    ],
  }),

  // ---------------- Employment & HR
  contract({
    slug: 'employment-offer-letter',
    title: 'Employment Offer Letter',
    description:
      'Offer a role with start date, pay and key terms, for the candidate to accept by signing.',
    category: 'Employment & HR',
    subcategory: 'Offer Letters',
    tags: ['offer', 'hiring', 'employment'],
    documentType: 'employment',
    jurisdiction: JURIS,
    roles: [
      { key: 'employer', label: 'Employer', role: 'signer' },
      { key: 'candidate', label: 'Candidate', role: 'signer' },
    ],
    signingOrder: true,
    variables: [
      v('company_name', 'Company Name'),
      v('candidate_name', 'Candidate Name'),
      v('job_title', 'Job Title'),
      v('start_date', 'Start Date', 'date'),
      v('salary', 'Annual Salary', 'currency'),
      v('employment_type', 'Employment Type', 'dropdown', true, {
        options: ['Full time', 'Part time', 'Fixed term'],
      }),
      v('respond_by', 'Please Respond By', 'date'),
    ],
    sections: [
      {
        heading: 'The Offer',
        body: [
          'We are pleased to offer you the position named in the Key Terms, starting on the Start Date.',
        ],
      },
      {
        heading: 'Pay and Benefits',
        body: [
          'Your Annual Salary is paid on the company’s usual payroll schedule. Benefits are described in the company’s current policies.',
        ],
      },
      {
        heading: 'Conditions',
        body: [
          'This offer may depend on checks the law allows, such as proof of the right to work. Employment terms and notice periods are governed by the law where you work.',
        ],
      },
      { heading: 'Accepting', body: ['To accept, please sign below by the Respond By date.'] },
    ],
  }),
  contract({
    slug: 'employee-acknowledgment',
    title: 'Employee Acknowledgment',
    description: 'Record that an employee received and read a handbook or policy.',
    category: 'Employment & HR',
    subcategory: 'Onboarding',
    tags: ['handbook', 'policy', 'acknowledgment'],
    documentType: 'employment',
    roles: [{ key: 'employee', label: 'Employee', role: 'signer' }],
    variables: [
      v('company_name', 'Company Name'),
      v('employee_name', 'Employee Name'),
      v('policy_name', 'Policy or Handbook Name'),
      v('version_date', 'Policy Version Date', 'date'),
    ],
    sections: [
      {
        heading: 'Acknowledgment',
        body: [
          'I confirm I have received and read the Policy named in the Key Terms, and I understand I can ask questions about it at any time.',
        ],
      },
      {
        heading: 'Changes',
        body: ['I understand the Company may update the Policy and will tell me about changes.'],
      },
    ],
  }),
  contract({
    slug: 'confidentiality-agreement',
    title: 'Confidentiality Agreement',
    description:
      'A one-way confidentiality agreement for an employee or contractor handling company information.',
    category: 'Employment & HR',
    subcategory: 'Confidentiality',
    tags: ['confidentiality', 'employee', 'nda'],
    documentType: 'nda',
    roles: twoParty('Company', 'Recipient'),
    variables: [
      v('company_name', 'Company Name'),
      v('recipient_name', 'Recipient Name'),
      v('effective_date', 'Effective Date', 'date'),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Confidential Information',
        body: [
          'Confidential Information is the Company’s non-public business, customer, technical and financial information that the Recipient learns while working with the Company.',
        ],
      },
      {
        heading: 'Duties',
        body: [
          'The Recipient will keep Confidential Information private, use it only for the Company’s work, and return it when the relationship ends.',
        ],
      },
      {
        heading: 'Lawful Reporting',
        body: [
          'Nothing here stops the Recipient from reporting possible wrongdoing to authorities or doing anything else the law protects.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'contractor-onboarding-form',
    title: 'Contractor Onboarding Form',
    description: 'Collect a new contractor’s details and confirmations in one signed form.',
    category: 'Employment & HR',
    subcategory: 'Onboarding',
    tags: ['onboarding', 'contractor', 'form'],
    documentType: 'other',
    roles: [{ key: 'contractor', label: 'Contractor', role: 'signer' }],
    variables: [
      v('contractor_name', 'Contractor Name'),
      v('business_name', 'Business Name', 'text', false),
      v('address', 'Address', 'address'),
      v('email', 'Contact Email', 'email'),
      v('phone', 'Phone', 'phone'),
      v('start_date', 'Start Date', 'date'),
    ],
    sections: [
      {
        heading: 'Details',
        body: [
          'The details in the Key Terms are correct, and the Contractor will tell the Company about any changes.',
        ],
      },
      {
        heading: 'Confirmations',
        body: [
          'The Contractor confirms they will follow the Company’s reasonable site, security and data policies while working with it.',
        ],
      },
    ],
  }),

  // ---------------- Finance
  contract({
    slug: 'promissory-note',
    title: 'Promissory Note',
    description: 'A written promise to repay a loan, with amount, schedule and interest recorded.',
    category: 'Finance',
    subcategory: 'Loans',
    tags: ['loan', 'repayment', 'note'],
    documentType: 'other',
    jurisdiction: JURIS,
    roles: twoParty('Borrower', 'Lender'),
    variables: [
      v('borrower_name', 'Borrower Name'),
      v('lender_name', 'Lender Name'),
      v('amount', 'Loan Amount', 'currency'),
      v('rate', 'Interest Rate (% per year)', 'number', true, { defaultValue: '0' }),
      v('schedule', 'Repayment Schedule', 'long_text'),
      v('due_date', 'Final Due Date', 'date'),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Promise to Pay',
        body: [
          'The Borrower promises to repay the Lender the Loan Amount, plus interest at the Interest Rate, by the Final Due Date.',
        ],
      },
      {
        heading: 'Repayment',
        body: [
          'Payments are made according to the Repayment Schedule. The Borrower may repay early without penalty.',
        ],
      },
      {
        heading: 'Late Payment',
        body: [
          'If a payment is more than fifteen days late, the Lender may ask for the full remaining amount, as far as the law allows. Interest limits differ by place.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'payment-plan-agreement',
    title: 'Payment Plan Agreement',
    description: 'Agree to pay an outstanding balance in instalments.',
    category: 'Finance',
    subcategory: 'Payments',
    tags: ['instalments', 'balance', 'payment plan'],
    documentType: 'agreement',
    roles: twoParty('Creditor', 'Customer'),
    variables: [
      v('creditor_name', 'Creditor Name'),
      v('customer_name', 'Customer Name'),
      v('balance', 'Outstanding Balance', 'currency'),
      v('instalment', 'Instalment Amount', 'currency'),
      v('frequency', 'Payment Frequency', 'dropdown', true, {
        options: ['Weekly', 'Every two weeks', 'Monthly'],
      }),
      v('first_payment', 'First Payment Date', 'date'),
    ],
    sections: [
      {
        heading: 'Plan',
        body: [
          'The Customer will pay the Outstanding Balance in Instalments at the Payment Frequency, starting on the First Payment Date.',
        ],
      },
      {
        heading: 'Missed Payments',
        body: [
          'If an instalment is missed, the Creditor will give written notice and ten days to catch up before ending the plan.',
        ],
      },
    ],
  }),

  // ---------------- Real Estate
  contract({
    slug: 'basic-lease',
    title: 'Basic Lease Template',
    description:
      'A simple residential lease with rent, deposit and term. Tenancy law varies widely: review locally.',
    category: 'Real Estate',
    subcategory: 'Lease Agreements',
    tags: ['lease', 'rental', 'tenant', 'landlord'],
    documentType: 'agreement',
    jurisdiction: JURIS,
    roles: twoParty('Landlord', 'Tenant'),
    variables: [
      v('landlord_name', 'Landlord Name'),
      v('tenant_name', 'Tenant Name'),
      v('property', 'Property Address', 'address'),
      v('start_date', 'Lease Start Date', 'date'),
      v('end_date', 'Lease End Date', 'date'),
      v('rent', 'Monthly Rent', 'currency'),
      v('deposit', 'Security Deposit', 'currency'),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Premises and Term',
        body: [
          'The Landlord rents the Property to the Tenant from the Lease Start Date to the Lease End Date.',
        ],
      },
      {
        heading: 'Rent',
        body: [
          'The Tenant will pay the Monthly Rent on the first day of each month by a method the parties agree.',
        ],
      },
      {
        heading: 'Deposit',
        body: [
          'The Tenant pays the Security Deposit at signing. It will be held and returned as the law where the Property is located requires.',
        ],
      },
      {
        heading: 'Use and Care',
        body: [
          'The Tenant will use the Property as a home, keep it in good condition, and report repairs promptly. The Landlord will make repairs the law requires.',
        ],
      },
      {
        heading: 'Local Rules',
        body: [
          'Tenancy laws differ by place and may add rights or duties not listed here. Where they conflict with this lease, the law applies.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'rental-application',
    title: 'Rental Application',
    description: 'Collect an applicant’s details and consent for a rental property.',
    category: 'Real Estate',
    subcategory: 'Rental Applications',
    tags: ['application', 'tenant', 'screening'],
    documentType: 'other',
    jurisdiction: JURIS,
    roles: [{ key: 'applicant', label: 'Applicant', role: 'signer' }],
    variables: [
      v('applicant_name', 'Applicant Name'),
      v('property', 'Property Applied For', 'address'),
      v('current_address', 'Current Address', 'address'),
      v('email', 'Email', 'email'),
      v('phone', 'Phone', 'phone'),
      v('move_in', 'Desired Move-in Date', 'date'),
      v('employer', 'Employer', 'text', false),
    ],
    sections: [
      {
        heading: 'Application',
        body: [
          'The Applicant applies to rent the Property and confirms the information in the Key Terms is true and complete.',
        ],
      },
      {
        heading: 'Consent',
        body: [
          'The Applicant consents to reference and background checks that the law allows, for this application only.',
        ],
      },
    ],
  }),
  contract({
    slug: 'maintenance-request-form',
    title: 'Maintenance Request Form',
    description: 'Record a maintenance request and the tenant’s permission to enter.',
    category: 'Real Estate',
    subcategory: 'Property Notices',
    tags: ['maintenance', 'repair', 'tenant'],
    documentType: 'other',
    roles: [{ key: 'tenant', label: 'Tenant', role: 'signer' }],
    variables: [
      v('tenant_name', 'Tenant Name'),
      v('property', 'Property Address', 'address'),
      v('issue', 'Describe the Issue', 'long_text'),
      v('urgency', 'Urgency', 'dropdown', true, {
        options: ['Emergency', 'Within 48 hours', 'Routine'],
      }),
      v('entry_ok', 'Permission to Enter When Absent', 'checkbox', false),
    ],
    sections: [
      { heading: 'Request', body: ['The Tenant asks for the repair described in the Key Terms.'] },
      {
        heading: 'Access',
        body: [
          'If permission is given in the Key Terms, the Landlord or a contractor may enter during reasonable hours to make the repair.',
        ],
      },
    ],
  }),

  // ---------------- Legal
  contract({
    slug: 'general-release',
    title: 'General Release',
    description:
      'One party releases another from claims about a specific matter, usually in exchange for payment.',
    category: 'Legal',
    subcategory: 'Releases',
    tags: ['release', 'waiver', 'settlement'],
    documentType: 'release',
    jurisdiction: JURIS,
    roles: twoParty('Releasing Party', 'Released Party'),
    variables: [
      v('releasing', 'Releasing Party Name'),
      v('released', 'Released Party Name'),
      v('matter', 'Matter Being Released', 'long_text'),
      v('payment', 'Payment', 'currency', false),
      v('governing_law', 'Governing Law (state or country)'),
    ],
    sections: [
      {
        heading: 'Release',
        body: [
          'In exchange for the Payment (if any), the Releasing Party releases the Released Party from claims arising from the Matter described in the Key Terms.',
        ],
      },
      {
        heading: 'Limits',
        body: [
          'Some claims cannot be released under the law. This release does not cover claims that are not about the Matter.',
        ],
      },
      ...boilerplate(),
    ],
  }),
  contract({
    slug: 'consent-and-release-form',
    title: 'Consent and Release Form',
    description: 'Consent to use a person’s photo, video or quotes for a stated purpose.',
    category: 'Legal',
    subcategory: 'Consents',
    tags: ['media', 'photo', 'consent'],
    documentType: 'other',
    roles: [{ key: 'participant', label: 'Participant', role: 'signer' }],
    variables: [
      v('organization', 'Organization Name'),
      v('participant_name', 'Participant Name'),
      v('purpose', 'How the Material Will Be Used', 'long_text'),
      v('date', 'Date', 'date'),
    ],
    sections: [
      {
        heading: 'Consent',
        body: [
          'The Participant allows the Organization to record and use their image, voice or words for the purpose described in the Key Terms.',
        ],
      },
      {
        heading: 'Withdrawing',
        body: [
          'The Participant may withdraw consent for future use by writing to the Organization. Material already published may remain.',
        ],
      },
    ],
  }),

  // ---------------- Sales & Proposals
  contract({
    slug: 'sales-proposal',
    title: 'Sales Proposal',
    description: 'A product or service proposal with pricing options for the customer to accept.',
    category: 'Sales & Proposals',
    subcategory: 'Proposals',
    tags: ['sales', 'proposal', 'pricing'],
    documentType: 'agreement',
    roles: [
      { key: 'customer', label: 'Customer', role: 'signer' },
      { key: 'sales_rep', label: 'Sales Representative', role: 'signer' },
    ],
    variables: [
      v('company_name', 'Company Name'),
      v('customer_name', 'Customer Name'),
      v('offering', 'Products or Services', 'long_text'),
      v('price', 'Total Price', 'currency'),
      v('valid_until', 'Offer Valid Until', 'date'),
    ],
    sections: [
      {
        heading: 'Proposal',
        body: [
          'The Company proposes to provide the products or services described in the Key Terms.',
        ],
      },
      {
        heading: 'Pricing',
        body: [
          'The Total Price applies until the Offer Valid Until date. Taxes are added where required.',
        ],
      },
      { heading: 'Acceptance', body: ['Signing below accepts this proposal on these terms.'] },
    ],
  }),
  contract({
    slug: 'quote-acceptance',
    title: 'Quote Acceptance',
    description:
      'Let a customer accept a quote by signing, with the quote number and amount recorded.',
    category: 'Sales & Proposals',
    subcategory: 'Quotes',
    tags: ['quote', 'estimate', 'acceptance'],
    documentType: 'agreement',
    roles: [{ key: 'customer', label: 'Customer', role: 'signer' }],
    variables: [
      v('company_name', 'Company Name'),
      v('customer_name', 'Customer Name'),
      v('quote_number', 'Quote Number'),
      v('amount', 'Quoted Amount', 'currency'),
      v('quote_date', 'Quote Date', 'date'),
    ],
    sections: [
      {
        heading: 'Acceptance',
        body: [
          'The Customer accepts the quote identified in the Key Terms for the Quoted Amount and asks the Company to proceed.',
        ],
      },
    ],
  }),
  contract({
    slug: 'client-approval-form',
    title: 'Client Approval Form',
    description: 'Get a client’s sign-off on a design, draft or plan before the next stage.',
    category: 'Sales & Proposals',
    subcategory: 'Approvals',
    tags: ['approval', 'sign-off', 'creative'],
    documentType: 'other',
    roles: [{ key: 'client', label: 'Client', role: 'signer' }],
    variables: [
      v('client_name', 'Client Name'),
      v('item', 'What Is Being Approved', 'long_text'),
      v('approval_date', 'Approval Date', 'date'),
      v('changes', 'Requested Changes', 'long_text', false),
    ],
    sections: [
      {
        heading: 'Approval',
        body: [
          'The Client approves the item described in the Key Terms, subject only to any Requested Changes listed.',
        ],
      },
    ],
  }),

  // ---------------- Personal
  contract({
    slug: 'permission-form',
    title: 'Permission Form',
    description: 'A parent or guardian gives permission for an activity or trip.',
    category: 'Personal',
    subcategory: 'Permissions',
    tags: ['permission', 'guardian', 'activity'],
    documentType: 'other',
    roles: [{ key: 'guardian', label: 'Parent or Guardian', role: 'signer' }],
    variables: [
      v('organizer', 'Organizer'),
      v('participant_name', 'Participant Name'),
      v('activity', 'Activity or Trip', 'long_text'),
      v('activity_date', 'Date of Activity', 'date'),
      v('emergency_phone', 'Emergency Contact Phone', 'phone'),
    ],
    sections: [
      {
        heading: 'Permission',
        body: [
          'I give permission for the participant named in the Key Terms to take part in the Activity on the date shown.',
        ],
      },
      {
        heading: 'Emergency',
        body: [
          'In an emergency, the Organizer may seek urgent care and will call the Emergency Contact.',
        ],
      },
    ],
  }),
  contract({
    slug: 'general-acknowledgment',
    title: 'General Acknowledgment',
    description: 'A simple form to confirm that someone received or understood something.',
    category: 'Personal',
    subcategory: 'Acknowledgments',
    tags: ['acknowledgment', 'receipt', 'confirmation'],
    documentType: 'other',
    roles: [{ key: 'signer', label: 'Signer', role: 'signer' }],
    variables: [
      v('signer_name', 'Signer Name'),
      v('subject', 'What Is Acknowledged', 'long_text'),
      v('date', 'Date', 'date'),
    ],
    sections: [
      {
        heading: 'Acknowledgment',
        body: ['I confirm I received and understand the item described in the Key Terms.'],
      },
    ],
  }),

  // ---------------- Nonprofit
  contract({
    slug: 'volunteer-agreement',
    title: 'Volunteer Agreement',
    description: 'Set expectations for a volunteer role, including conduct and safety.',
    category: 'Nonprofit',
    subcategory: 'Volunteers',
    tags: ['volunteer', 'nonprofit', 'conduct'],
    documentType: 'other',
    roles: twoParty('Organization', 'Volunteer'),
    variables: [
      v('organization', 'Organization Name'),
      v('volunteer_name', 'Volunteer Name'),
      v('role', 'Volunteer Role'),
      v('start_date', 'Start Date', 'date'),
      v('emergency_contact', 'Emergency Contact', 'text'),
    ],
    sections: [
      {
        heading: 'Role',
        body: [
          'The Volunteer agrees to help in the Role described, without pay, starting on the Start Date.',
        ],
      },
      {
        heading: 'Conduct and Safety',
        body: [
          'The Volunteer will follow the Organization’s conduct and safety guidance and report any concerns.',
        ],
      },
      { heading: 'Ending', body: ['Either side may end this arrangement at any time.'] },
    ],
  }),
  contract({
    slug: 'donation-acknowledgment',
    title: 'Donation Acknowledgment',
    description:
      'Acknowledge a donation received. Tax receipt rules differ by country: review locally.',
    category: 'Nonprofit',
    subcategory: 'Donations',
    tags: ['donation', 'receipt', 'nonprofit'],
    documentType: 'other',
    jurisdiction: JURIS,
    roles: [{ key: 'organization', label: 'Organization Representative', role: 'signer' }],
    variables: [
      v('organization', 'Organization Name'),
      v('donor_name', 'Donor Name'),
      v('amount', 'Donation Amount', 'currency'),
      v('donation_date', 'Donation Date', 'date'),
      v('goods', 'Goods or Services Given in Return', 'text', true, { defaultValue: 'None' }),
    ],
    sections: [
      {
        heading: 'Acknowledgment',
        body: ['The Organization acknowledges receiving the donation described in the Key Terms.'],
      },
      {
        heading: 'Tax',
        body: [
          'Whether a donation is tax-deductible depends on the law where the donor and the Organization are based.',
        ],
      },
    ],
  }),
];

export const LIBRARY_BY_SLUG: Record<string, LibraryEntry> = Object.fromEntries(
  LIBRARY.map((e) => [e.slug, e]),
);

export const LIBRARY_CATEGORIES: { name: string; subcategories: string[] }[] = [
  {
    name: 'Contracts',
    subcategories: [
      'Service Agreements',
      'Contractor Agreements',
      'Sales Agreements',
      'Consulting Agreements',
    ],
  },
  { name: 'Agreements', subcategories: ['Confidentiality'] },
  { name: 'Business', subcategories: ['Proposals', 'Vendors', 'Partnerships', 'Projects'] },
  {
    name: 'Employment & HR',
    subcategories: ['Employment Agreements', 'Offer Letters', 'Onboarding', 'Confidentiality'],
  },
  { name: 'Finance', subcategories: ['Loans', 'Payments'] },
  {
    name: 'Real Estate',
    subcategories: ['Lease Agreements', 'Rental Applications', 'Property Notices'],
  },
  { name: 'Legal', subcategories: ['Releases', 'Consents'] },
  { name: 'Sales & Proposals', subcategories: ['Proposals', 'Quotes', 'Approvals'] },
  { name: 'Personal', subcategories: ['Personal Agreements', 'Permissions', 'Acknowledgments'] },
  { name: 'Nonprofit', subcategories: ['Volunteers', 'Donations'] },
];
