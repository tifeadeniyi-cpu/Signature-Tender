'use client';
import { useActionState } from 'react';
import { saveBillingSettingsAction } from '@/app/app/billing/actions';
import { Button } from '@/components/ui/button';
import { Alert } from '@/components/ui/feedback';

export interface SettingsValues {
  billingName: string;
  billingEmail: string;
  addressLine1: string;
  addressLine2: string;
  city: string;
  region: string;
  postalCode: string;
  taxId: string;
  country: string;
  receiptRecipients: string;
  notifySubscription: boolean;
  notifyReceipts: boolean;
  allocationMode: 'caps' | 'reserved';
  memberDefault: 'shared' | 'none';
  accountType: '' | 'individual' | 'organization';
}

const COUNTRIES = [
  ['US', 'United States (USD)'],
  ['CA', 'Canada'],
  ['GB', 'United Kingdom'],
  ['AU', 'Australia'],
];

function Field({
  name,
  label,
  defaultValue,
  type = 'text',
  hint,
  disabled,
}: {
  name: string;
  label: string;
  defaultValue: string;
  type?: string;
  hint?: string;
  disabled?: boolean;
}) {
  return (
    <label className="flex flex-col gap-1 text-sm">
      <span className="font-semibold text-heading">{label}</span>
      <input
        name={name}
        type={type}
        defaultValue={defaultValue}
        disabled={disabled}
        className="rounded-lg border border-border px-3 py-2 disabled:bg-slate-50"
      />
      {hint ? <span className="text-xs text-slate-text">{hint}</span> : null}
    </label>
  );
}

export function BillingSettingsForm({
  values,
  organization,
  canManage,
  subscribed,
}: {
  values: SettingsValues;
  organization: boolean;
  canManage: boolean;
  subscribed: boolean;
}) {
  const [state, act, pending] = useActionState(saveBillingSettingsAction, null);
  const d = !canManage;
  return (
    <form action={act} className="flex flex-col gap-6">
      {d ? (
        <Alert tone="info">
          You can view these settings. Only billing administrators can change them.
        </Alert>
      ) : null}
      <fieldset className="grid gap-4 sm:grid-cols-2" disabled={d}>
        <legend className="mb-2 font-display text-lg text-heading">
          {organization ? 'Organization billing details' : 'Billing details'}
        </legend>
        <Field
          name="billingName"
          label={organization ? 'Organization legal name' : 'Billing name'}
          defaultValue={values.billingName}
        />
        <Field
          name="billingEmail"
          label={organization ? 'Billing contact email' : 'Billing email'}
          type="email"
          defaultValue={values.billingEmail}
        />
        <Field name="addressLine1" label="Address line 1" defaultValue={values.addressLine1} />
        <Field name="addressLine2" label="Address line 2" defaultValue={values.addressLine2} />
        <Field name="city" label="City" defaultValue={values.city} />
        <Field name="region" label="State / province / region" defaultValue={values.region} />
        <Field name="postalCode" label="Postal code" defaultValue={values.postalCode} />
        <Field
          name="taxId"
          label={organization ? 'Tax / VAT ID (optional)' : 'Tax ID (optional)'}
          defaultValue={values.taxId}
        />
        <label className="flex flex-col gap-1 text-sm">
          <span className="font-semibold text-heading">Billing country</span>
          <select
            name="country"
            defaultValue={values.country}
            className="rounded-lg border border-border px-3 py-2"
          >
            <option value="">Not set (USD)</option>
            {COUNTRIES.map(([c, l]) => (
              <option key={c} value={c}>
                {l}
              </option>
            ))}
            {values.country && !COUNTRIES.some(([c]) => c === values.country) ? (
              <option value={values.country}>{values.country}</option>
            ) : null}
          </select>
          <span className="text-xs text-slate-text">
            Credit prices follow your billing country, not where you are travelling.
            {subscribed
              ? ' Changing it does not re-price your current subscription; a currency change needs a new subscription.'
              : ''}
          </span>
        </label>
      </fieldset>

      <fieldset className="flex flex-col gap-3" disabled={d}>
        <legend className="mb-2 font-display text-lg text-heading">
          Receipts and notifications
        </legend>
        <Field
          name="receiptRecipients"
          label={organization ? 'Invoice notification recipients' : 'Extra receipt recipients'}
          defaultValue={values.receiptRecipients}
          hint="Email addresses separated by commas (up to 10)."
        />
        <input type="hidden" name="notifyReceiptsSet" value="1" />
        <label className="flex items-center gap-2 text-sm">
          <input type="checkbox" name="notifyReceipts" defaultChecked={values.notifyReceipts} />{' '}
          Email receipts for purchases
        </label>
        <input type="hidden" name="notifySubscriptionSet" value="1" />
        <label className="flex items-center gap-2 text-sm">
          <input
            type="checkbox"
            name="notifySubscription"
            defaultChecked={values.notifySubscription}
          />{' '}
          Subscription renewal and payment notices
        </label>
      </fieldset>

      {organization ? (
        <fieldset className="grid gap-4 sm:grid-cols-2" disabled={d}>
          <legend className="mb-2 font-display text-lg text-heading">Spending controls</legend>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-heading">Team allocation policy</span>
            <select
              name="allocationMode"
              defaultValue={values.allocationMode}
              className="rounded-lg border border-border px-3 py-2"
            >
              <option value="caps">Spending caps (limits may exceed the current balance)</option>
              <option value="reserved">
                Reserved budgets (limits are held and cannot exceed the balance)
              </option>
            </select>
          </label>
          <label className="flex flex-col gap-1 text-sm">
            <span className="font-semibold text-heading">Members without an allocation</span>
            <select
              name="memberDefault"
              defaultValue={values.memberDefault}
              className="rounded-lg border border-border px-3 py-2"
            >
              <option value="shared">May spend from the shared organization pool</option>
              <option value="none">No spending access until allocated</option>
            </select>
          </label>
          <p className="text-xs text-slate-text sm:col-span-2">
            Purchase permission and billing administrator access come from roles (Owner, Admin,
            Billing Administrator). Finance Viewers can read billing but not change it. Manage roles
            in Team &amp; Settings.
          </p>
        </fieldset>
      ) : null}

      <fieldset disabled={d}>
        <legend className="mb-2 font-display text-lg text-heading">Account type</legend>
        <select
          name="accountType"
          defaultValue={values.accountType}
          className="rounded-lg border border-border px-3 py-2 text-sm"
        >
          <option value="">Automatic (organization when it has more than one member)</option>
          <option value="individual">Individual</option>
          <option value="organization">Organization</option>
        </select>
      </fieldset>

      {canManage ? (
        <div className="flex items-center gap-3">
          <Button type="submit" loading={pending}>
            Save billing settings
          </Button>
          {state ? (
            <Alert tone={state.ok ? 'success' : 'error'} className="flex-1">
              {state.message}
            </Alert>
          ) : null}
        </div>
      ) : null}
    </form>
  );
}
